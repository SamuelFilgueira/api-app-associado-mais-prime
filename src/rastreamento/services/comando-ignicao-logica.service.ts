import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import type { BaseOrigin } from 'src/config/tenant.config';
import { TravaService } from 'src/infra/redis/trava.service';
import {
  estadoEfetivo,
  lerBooleanoDeEntrada,
} from 'src/rastreamento/domain/estado-veiculo';
import {
  LogicaTelemetriaService,
  TELEMETRIA_IGNICAO_DESLIGADA,
  TELEMETRIA_IGNICAO_LIGADA,
  TipoDeTelemetriaLogica,
} from 'src/rastreamento/logica/services/logica-telemetria.service';
import { LogicaTelemetriaRepository } from 'src/rastreamento/repositories/logica-telemetria.repository';
import {
  RegistroDeComando,
  VeiculoRastreamentoRepository,
  VinculoDoVeiculo,
} from 'src/rastreamento/repositories/veiculo-rastreamento.repository';
import type { AutorDoComando } from 'src/rastreamento/services/comandos-veiculo.service';
import { garantirRastreamentoLiberado } from 'src/rastreamento/services/rastreamento-liberado';
import { sobTravaDoVeiculo } from 'src/rastreamento/services/trava-do-veiculo';
import { DomainError, IntegrationError } from 'src/shared/erros/erros';

export interface EstadoDoAlertaDeIgnicao {
  notificacaoIgnicao: boolean;
}

type RegistroBase = Omit<RegistroDeComando, 'resultado' | 'erro'>;

/** Os dois vínculos de telemetria do alerta e a coluna que registra cada um. */
const TELEMETRIAS: ReadonlyArray<{
  tipo: TipoDeTelemetriaLogica;
  coluna: 'ignicaoLigada' | 'ignicaoDesligada';
}> = [
  { tipo: TELEMETRIA_IGNICAO_LIGADA, coluna: 'ignicaoLigada' },
  { tipo: TELEMETRIA_IGNICAO_DESLIGADA, coluna: 'ignicaoDesligada' },
];

function veiculoNaoEncontrado(): DomainError {
  return new DomainError(
    'RASTREAMENTO_VEICULO_NAO_ENCONTRADO',
    'Veículo não encontrado para ativar o alerta de ignição.',
    { status: 404 },
  );
}

/** Texto do erro para a auditoria (a coluna tem 255 caracteres). */
function descreverErro(erro: unknown): string {
  if (erro instanceof IntegrationError) {
    const mensagem = erro.detalhes?.mensagem;
    return typeof mensagem === 'string' && mensagem
      ? `${erro.code}: ${mensagem}`
      : erro.code;
  }
  return erro instanceof Error ? erro.message : String(erro);
}

/**
 * Alerta de ignição (ligada e desligada) para veículo rastreado pela Lógica.
 *
 * O estado continua sendo o do VEÍCULO (`UserVehicle.notificacaoIgnicao`),
 * o mesmo que o comando da M7 grava e que decide o push. O que muda é o que
 * vai ao provedor: em vez de um comando, o cadastro dos vínculos de
 * telemetria tipo 1 e 4 na Lógica — é ele que faz a Lógica chamar o webhook.
 *
 * - LIGAR: a Lógica primeiro, o estado local depois. Se a Lógica falhar, o
 *   app recebe o erro e nada fica "ligado" sem evento chegando.
 * - DESLIGAR: o estado local primeiro (o push para na hora), a Lógica
 *   depois — e só se nenhum outro vínculo ativo do chassi ainda quer o
 *   alerta. Falha da Lógica aqui não desfaz o desligamento: a sobra é um
 *   evento que chega e não vira push.
 *
 * Usa a mesma trava por chassi dos comandos da M7. Sem checagem de posse,
 * como todo o rastreamento: o vínculo do usuário logado só tem preferência.
 */
@Injectable()
export class ComandoIgnicaoLogicaService {
  private readonly logger = new Logger(ComandoIgnicaoLogicaService.name);

  constructor(
    private readonly veiculos: VeiculoRastreamentoRepository,
    private readonly telemetrias: LogicaTelemetriaRepository,
    private readonly logica: LogicaTelemetriaService,
    private readonly trava: TravaService,
  ) {}

  async ignicao(
    chassi: string,
    evtIgn: unknown,
    baseOrigin: BaseOrigin,
    autor: AutorDoComando,
  ): Promise<EstadoDoAlertaDeIgnicao> {
    const normalizado = typeof chassi === 'string' ? chassi.trim() : '';
    if (!normalizado) throw new BadRequestException('Chassi é obrigatório');

    await garantirRastreamentoLiberado(this.veiculos, normalizado);
    const ligar = lerBooleanoDeEntrada(evtIgn);
    if (ligar === null) {
      throw new BadRequestException(
        'Campo evt_ign inválido. Use true/false ou 1/0.',
      );
    }

    return sobTravaDoVeiculo(this.trava, this.logger, normalizado, () =>
      ligar
        ? this.ligar(normalizado, baseOrigin, autor)
        : this.desligar(normalizado, baseOrigin, autor),
    );
  }

  /**
   * O alerta está ligado para este veículo? Só quando o estado local diz que
   * sim E a telemetria de ignição está cadastrada na Lógica — um valor
   * herdado da conta, sem cadastro na Lógica, não gera evento nenhum.
   */
  async status(
    chassi: string,
    autor: AutorDoComando,
  ): Promise<EstadoDoAlertaDeIgnicao> {
    const normalizado = typeof chassi === 'string' ? chassi.trim() : '';
    if (!normalizado) throw new BadRequestException('Chassi é obrigatório');

    const vinculo = await this.veiculos.vinculo(normalizado, autor.userId, {
      somenteAtivos: true,
    });
    if (
      !vinculo ||
      !estadoEfetivo(vinculo.veiculo, vinculo.usuario).notificacaoIgnicao
    ) {
      return { notificacaoIgnicao: false };
    }
    const cadastro = await this.telemetrias.porChassi(normalizado);
    return { notificacaoIgnicao: cadastro?.ignicaoLigada === true };
  }

  // ------------------------------------------------------------------

  private async ligar(
    chassi: string,
    baseOrigin: BaseOrigin,
    autor: AutorDoComando,
  ): Promise<EstadoDoAlertaDeIgnicao> {
    const vinculo = await this.exigirVinculo(chassi, autor);
    const registro = this.registro(vinculo, chassi, baseOrigin, autor, true);

    try {
      const veiculo = await this.logica.veiculoPorChassi(chassi, baseOrigin);
      if (!veiculo) throw veiculoNaoEncontrado();

      // A linha vem ANTES do cadastro na Lógica: se a ignição ligar logo em
      // seguida, o webhook já encontra o veículo.
      await this.telemetrias.gravar({
        veiculoId: veiculo.id,
        chassi,
        placa: veiculo.placa || null,
        baseOrigin,
      });

      // Cadastra só o que falta: outro usuário do mesmo veículo (ou uma
      // tentativa anterior) pode já ter cadastrado.
      const ativos = await this.logica.tiposAtivos(veiculo.id, baseOrigin);
      for (const { tipo, coluna } of TELEMETRIAS) {
        if (!ativos.has(tipo)) {
          await this.logica.adicionar(veiculo.id, tipo, baseOrigin);
        }
        await this.telemetrias.marcar(veiculo.id, { [coluna]: true });
      }
    } catch (erro) {
      await this.registrarFalha(registro, erro);
      throw erro;
    }

    const gravou = await this.veiculos.gravarEstado(
      vinculo,
      {
        ...estadoEfetivo(vinculo.veiculo, vinculo.usuario),
        notificacaoIgnicao: true,
      },
      { ...registro, resultado: 'OK' },
    );
    if (!gravou) throw veiculoNaoEncontrado();
    return { notificacaoIgnicao: true };
  }

  private async desligar(
    chassi: string,
    baseOrigin: BaseOrigin,
    autor: AutorDoComando,
  ): Promise<EstadoDoAlertaDeIgnicao> {
    const vinculo = await this.exigirVinculo(chassi, autor);
    const registro = this.registro(vinculo, chassi, baseOrigin, autor, false);

    await this.veiculos.gravarEstado(
      vinculo,
      {
        ...estadoEfetivo(vinculo.veiculo, vinculo.usuario),
        notificacaoIgnicao: false,
      },
      { ...registro, resultado: 'OK' },
    );

    // Outro vínculo ativo do mesmo chassi ainda quer o alerta: o cadastro na
    // Lógica continua, e o push dele também.
    if (await this.veiculos.haAlertaLigado(chassi)) {
      return { notificacaoIgnicao: false };
    }

    const cadastro = await this.telemetrias.porChassi(chassi);
    if (!cadastro) return { notificacaoIgnicao: false };

    const removidos = await this.removerDaLogica(
      cadastro.veiculoId,
      baseOrigin,
      registro,
    );
    for (const { tipo, coluna } of TELEMETRIAS) {
      if (removidos.has(tipo)) {
        await this.telemetrias.marcar(cadastro.veiculoId, { [coluna]: false });
      }
    }
    return { notificacaoIgnicao: false };
  }

  /**
   * Remove os vínculos de telemetria na Lógica e devolve os tipos que
   * deixaram de estar cadastrados.
   *
   * A falha aqui é TRATADA, não engolida: o desligamento já está gravado (é
   * o estado local que decide o push), a falha vira linha de auditoria
   * `FALHA` e o cadastro continua marcado — o próximo "ligar" o reaproveita
   * e o próximo "desligar" tenta remover de novo.
   */
  private async removerDaLogica(
    veiculoId: number,
    baseOrigin: BaseOrigin,
    registro: RegistroBase,
  ): Promise<Set<TipoDeTelemetriaLogica>> {
    const removidos = new Set<TipoDeTelemetriaLogica>();
    try {
      const ativos = await this.logica.tiposAtivos(veiculoId, baseOrigin);
      for (const { tipo } of TELEMETRIAS) {
        if (ativos.has(tipo)) {
          await this.logica.remover(veiculoId, tipo, baseOrigin);
        }
        removidos.add(tipo);
      }
    } catch (erro) {
      this.logger.warn(
        `Alerta de ignição desligado no app, mas a telemetria continua cadastrada na Lógica (chassi ${registro.chassi}): ${descreverErro(erro)}`,
      );
      await this.registrarFalha(registro, erro);
    }
    return removidos;
  }

  private async exigirVinculo(
    chassi: string,
    autor: AutorDoComando,
  ): Promise<VinculoDoVeiculo> {
    const vinculo = await this.veiculos.vinculo(chassi, autor.userId);
    if (!vinculo) throw veiculoNaoEncontrado();
    return vinculo;
  }

  private registro(
    vinculo: VinculoDoVeiculo,
    chassi: string,
    baseOrigin: BaseOrigin,
    autor: AutorDoComando,
    valor: boolean,
  ): RegistroBase {
    return {
      userId: autor.userId,
      adminPanelUserId: autor.painelUserId ?? null,
      userVehicleId: vinculo.id,
      chassi,
      baseOrigin: baseOrigin ?? null,
      comando: 'IGNICAO',
      valor,
    };
  }

  /**
   * Linha de FALHA na auditoria. Se a própria auditoria falhar, isso vai
   * para o log e o erro original segue com quem chamou.
   */
  private async registrarFalha(
    registro: RegistroBase,
    erro: unknown,
  ): Promise<void> {
    try {
      await this.veiculos.registrarComando({
        ...registro,
        resultado: 'FALHA',
        erro: descreverErro(erro),
      });
    } catch (erroDaAuditoria) {
      this.logger.error(
        `Auditoria do alerta de ignição (chassi ${registro.chassi}) não gravada: ${erroDaAuditoria instanceof Error ? erroDaAuditoria.message : String(erroDaAuditoria)}`,
      );
    }
  }
}
