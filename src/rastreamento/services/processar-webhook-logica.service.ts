import { Injectable, Logger } from '@nestjs/common';
import { metricas } from 'src/infra/observability/metricas';
import { TravaService } from 'src/infra/redis/trava.service';
import { AlertaIgnicaoService } from 'src/notifications/services/alerta-ignicao.service';
import { WEBHOOK_LOGICA_QUEUE } from 'src/queue/filas';
import {
  EventoLogica,
  chassiSentinelaLogica,
  decidirEventoLogica,
  extrairEventosLogica,
  variantesDePlaca,
} from 'src/rastreamento/domain/evento-logica';
import { EventoLogicaRepository } from 'src/rastreamento/repositories/evento-logica.repository';
import { LogicaTelemetriaRepository } from 'src/rastreamento/repositories/logica-telemetria.repository';
import { VeiculoRastreamentoRepository } from 'src/rastreamento/repositories/veiculo-rastreamento.repository';

/** Nome do job do webhook da Lógica na `WEBHOOK_LOGICA_QUEUE`. */
export const JOB_EVENTO_LOGICA = 'logica-event';

/** Quanto a trava do veículo dura se o processo morrer no meio. */
const TTL_DA_TRAVA_DO_VEICULO_MS = 60_000;

/** O que a rota enfileira: o corpo inteiro e o instante em que chegou. */
export interface EntregaDoWebhookLogica {
  payload: unknown;
  /** Instante da chegada (ms), carimbado na rota. */
  recebidoEm: number;
}

export type DesfechoDoEventoLogica =
  /** Evento tratado agora (push decidido e, se for o caso, enfileirado). */
  | 'processado'
  /** Reenvio (mesmo tipo dentro da janela) ou nova tentativa de job já tratado. */
  | 'duplicado'
  /** Chegou depois de um evento mais novo já tratado para o veículo. */
  | 'descartado'
  /** Veículo não encontrado: gravado para diagnóstico, sem push. */
  | 'sem_veiculo'
  /** Alerta que não é de ignição: gravado para diagnóstico, sem push. */
  | 'nao_reconhecido';

/**
 * Outra execução está tratando um evento deste mesmo veículo agora. O job
 * falha e volta depois (retry da fila).
 */
export class VeiculoEmProcessamentoError extends Error {
  constructor(chave: string) {
    super(`Evento da Lógica para ${chave} já está em processamento`);
    this.name = 'VeiculoEmProcessamentoError';
  }
}

/**
 * Trata uma entrega do webhook da Lógica (ignição ligada/desligada).
 *
 * Por evento (um por veículo em `data`), sob trava POR VEÍCULO:
 * 1. descobre o chassi: `LogicaTelemetria` pelo `veiculoId`; reserva pela
 *    placa do cadastro local, quando ela leva a um único chassi;
 * 2. grava o evento com o payload inteiro (`provider = 'LOGICA'`); a nova
 *    tentativa do mesmo job reencontra a linha pelo hash;
 * 3. reenvio da Lógica (mesmo tipo em menos de 60 s) e evento fora de ordem
 *    ficam gravados, mas não geram push nem são marcados como processados;
 * 4. o push sai se ALGUM vínculo ativo do chassi está com o alerta ligado;
 * 5. só então o evento é marcado como processado.
 *
 * A trava é por veículo (e não por evento, como na M7) porque a decisão do
 * passo 3 compara com o último evento TRATADO do veículo: duas entregas do
 * mesmo veículo ao mesmo tempo precisam decidir uma depois da outra.
 *
 * Erro de banco e falha ao enfileirar o push PROPAGAM: o job falha e é
 * repetido. O corpo do webhook nunca vai para o log (tem CPF, nome e
 * telefone do cliente).
 */
@Injectable()
export class ProcessarWebhookLogicaService {
  private readonly logger = new Logger(ProcessarWebhookLogicaService.name);

  constructor(
    private readonly eventos: EventoLogicaRepository,
    private readonly telemetrias: LogicaTelemetriaRepository,
    private readonly veiculos: VeiculoRastreamentoRepository,
    private readonly alertas: AlertaIgnicaoService,
    private readonly trava: TravaService,
  ) {}

  async executar(
    entrega: EntregaDoWebhookLogica,
  ): Promise<{ resultados: DesfechoDoEventoLogica[] }> {
    const eventos = extrairEventosLogica(entrega.payload, entrega.recebidoEm);
    if (eventos.length === 0) {
      this.logger.warn(
        '[Webhook Lógica] Payload sem veículo — nada a gravar nem a notificar',
      );
      return { resultados: [] };
    }

    const resultados: DesfechoDoEventoLogica[] = [];
    for (const evento of eventos) {
      const chave = String(
        evento.veiculoId ?? chassiSentinelaLogica(evento).replace(':', '-'),
      );
      const travado = await this.trava.tentar(
        `rastreamento:webhook-logica:${chave}`,
        TTL_DA_TRAVA_DO_VEICULO_MS,
        () => this.tratar(evento, entrega.payload),
      );
      if (!travado.executou) throw new VeiculoEmProcessamentoError(chave);
      resultados.push(travado.valor);
    }
    return { resultados };
  }

  private async tratar(
    evento: EventoLogica,
    payload: unknown,
  ): Promise<DesfechoDoEventoLogica> {
    const chassi = await this.resolverChassi(evento);
    const registro = await this.eventos.registrar(
      evento,
      chassi ?? chassiSentinelaLogica(evento),
      payload,
    );
    if (registro.processado) {
      this.logger.log(
        `[Webhook Lógica] Evento já processado (veiculoId=${evento.veiculoId}) — nova tentativa ignorada`,
      );
      return 'duplicado';
    }

    if (!evento.tipo) {
      this.logger.warn(
        `[Webhook Lógica] Alerta que não é de ignição (veiculoId=${evento.veiculoId}) — gravado, sem push`,
      );
      await this.eventos.marcarProcessado(registro.id);
      return 'nao_reconhecido';
    }

    if (!chassi) {
      this.logger.warn(
        `[Webhook Lógica] Veículo não encontrado (veiculoId=${evento.veiculoId}, placa=${evento.placa ?? 'ausente'}) — gravado, sem push`,
      );
      await this.eventos.marcarProcessado(registro.id);
      return 'sem_veiculo';
    }

    const decisao = decidirEventoLogica(
      evento,
      await this.eventos.ultimoProcessado(chassi),
    );
    if (decisao !== 'notificar') {
      this.logger.log(
        `[Webhook Lógica] Evento ${decisao} (chassi=${chassi}, tipo=${evento.tipo}) — sem push`,
      );
      metricas.filaProcessados.inc({
        queue: WEBHOOK_LOGICA_QUEUE,
        name: JOB_EVENTO_LOGICA,
        resultado: 'descartado',
      });
      return decisao === 'duplicado' ? 'duplicado' : 'descartado';
    }

    if (await this.veiculos.haAlertaLigado(chassi)) {
      // A chave do evento torna o push idempotente por usuário: se este job
      // repetir depois de enfileirar, o mesmo alerta não entra de novo.
      await this.alertas.disparar(
        chassi,
        evento.tipo === 'IGNICAO_LIGADA' ? 'ligada' : 'desligada',
        { chaveDoEvento: evento.hash, placa: evento.placa },
      );
    } else {
      this.logger.log(
        `[Webhook Lógica] Nenhum veículo com alerta ligado para o chassi "${chassi}" — push não enviado`,
      );
    }

    if (!(await this.eventos.marcarProcessado(registro.id))) {
      // Só acontece se a trava expirou com esta execução ainda viva.
      this.logger.warn(
        `[Webhook Lógica] Evento ${registro.id} já estava marcado como processado por outra execução`,
      );
    }
    return 'processado';
  }

  /** Chassi local do veículo do evento; `null` se não deu para identificar. */
  private async resolverChassi(evento: EventoLogica): Promise<string | null> {
    if (evento.veiculoId !== null) {
      const cadastrado = await this.telemetrias.porVeiculoId(evento.veiculoId);
      if (cadastrado) return cadastrado.chassi;
    }
    return this.telemetrias.chassiPelaPlaca(variantesDePlaca(evento.placa));
  }
}
