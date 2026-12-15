import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import type { BaseOrigin } from 'src/config/tenant.config';
import { medirVendor } from 'src/infra/observability/metricas';
import {
  LOGICA_REQUEST_TIMEOUT,
  buildLogicaUrl,
} from 'src/rastreamento/logica/constants/logica.constants';
import { LogicaAuthService } from 'src/rastreamento/logica/services/logica-auth.service';
import {
  LogicaVeiculoInfo,
  TrajetosService,
} from 'src/rastreamento/logica/services/trajetos.service';
import { IntegrationError } from 'src/shared/erros/erros';
import { TenantCredentialsRegistry } from 'src/shared/tenant/tenant-credentials.registry';

/**
 * Tipos de telemetria da Lógica (`tipo` de `addTelemetria`/`removeTelemetria`).
 * Âncora (2) e velocidade (3) existem na API, mas não são usados aqui.
 */
export const TELEMETRIA_IGNICAO_LIGADA = 1;
export const TELEMETRIA_IGNICAO_DESLIGADA = 4;
export type TipoDeTelemetriaLogica =
  | typeof TELEMETRIA_IGNICAO_LIGADA
  | typeof TELEMETRIA_IGNICAO_DESLIGADA;

const VENDOR = 'logica';

interface RespostaComSessao {
  logado?: unknown;
}

interface RespostaDeOperacao extends RespostaComSessao {
  sucesso?: unknown;
  mensagem?: unknown;
}

interface RespostaDeLista extends RespostaComSessao {
  lista?: unknown;
}

function ehTimeout(erro: unknown): boolean {
  const codigo = (erro as { code?: unknown } | null)?.code;
  return codigo === 'ECONNABORTED' || codigo === 'ETIMEDOUT';
}

/**
 * Telemetria (alertas) de um veículo na Lógica Soluções: o que está
 * cadastrado, cadastrar e remover. É o vínculo de telemetria que faz a
 * Lógica chamar o webhook quando a ignição liga ou desliga.
 *
 * Sessão: usa o token da base guardado pelo `LogicaAuthService`. Só refaz o
 * login quando a resposta diz `logado: false` — a Lógica mantém UMA sessão
 * por usuário, e cada login derruba o token que os outros fluxos estão
 * usando; recusa da operação (`sucesso: false`) não é sessão vencida.
 */
@Injectable()
export class LogicaTelemetriaService {
  private readonly logger = new Logger(LogicaTelemetriaService.name);

  constructor(
    private readonly logicaAuth: LogicaAuthService,
    private readonly trajetos: TrajetosService,
    private readonly credenciais: TenantCredentialsRegistry,
  ) {}

  /** Veículo na Lógica pelo chassi; `null` se a base não o conhece. */
  veiculoPorChassi(
    chassi: string,
    base: BaseOrigin,
  ): Promise<LogicaVeiculoInfo | null> {
    return this.trajetos.buscarVeiculoPorChassi(
      chassi,
      base,
      this.credenciais.logica(base).token,
    );
  }

  /** Tipos de telemetria ATIVOS no veículo. */
  async tiposAtivos(veiculoId: number, base: BaseOrigin): Promise<Set<number>> {
    // Fora da chamada medida: URL não configurada não é falha do provedor.
    const url = buildLogicaUrl('/telemetriaList');
    const resposta = await this.comSessao<RespostaDeLista>(
      base,
      'telemetria-list',
      (token) =>
        axios.get(url, {
          params: { token, veiculoId: String(veiculoId) },
          timeout: LOGICA_REQUEST_TIMEOUT,
        }),
    );

    if (!Array.isArray(resposta.lista)) {
      throw new IntegrationError({
        vendor: VENDOR,
        base,
        tipo: 'resposta_invalida',
        detalhes: { operacao: 'telemetria-list' },
      });
    }
    const ativos = new Set<number>();
    for (const item of resposta.lista as Array<Record<string, unknown>>) {
      const tipo = Number(item?.tipo);
      if (item?.ativo === true && Number.isInteger(tipo)) ativos.add(tipo);
    }
    return ativos;
  }

  adicionar(
    veiculoId: number,
    tipo: TipoDeTelemetriaLogica,
    base: BaseOrigin,
  ): Promise<void> {
    return this.operar(
      '/addTelemetria',
      'telemetria-add',
      veiculoId,
      tipo,
      base,
    );
  }

  remover(
    veiculoId: number,
    tipo: TipoDeTelemetriaLogica,
    base: BaseOrigin,
  ): Promise<void> {
    return this.operar(
      '/removeTelemetria',
      'telemetria-remove',
      veiculoId,
      tipo,
      base,
    );
  }

  // ------------------------------------------------------------------

  private async operar(
    caminho: string,
    operacao: string,
    veiculoId: number,
    tipo: TipoDeTelemetriaLogica,
    base: BaseOrigin,
  ): Promise<void> {
    const url = buildLogicaUrl(caminho);
    const resposta = await this.comSessao<RespostaDeOperacao>(
      base,
      operacao,
      (token) => {
        const params = new URLSearchParams();
        params.append('token', token);
        params.append('veiculoId', String(veiculoId));
        params.append('tipo', String(tipo));
        return axios.post(url, params, {
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          timeout: LOGICA_REQUEST_TIMEOUT,
        });
      },
    );

    if (resposta.sucesso !== true) {
      // A mensagem da Lógica fica no log e nos detalhes; o app recebe a neutra.
      const mensagem =
        typeof resposta.mensagem === 'string' ? resposta.mensagem : '';
      this.logger.warn(
        `Lógica recusou ${operacao} (veiculoId=${veiculoId}, tipo=${tipo}, base=${base}): ${mensagem || 'sem mensagem'}`,
      );
      throw new IntegrationError({
        vendor: VENDOR,
        base,
        tipo: 'recusado',
        message:
          'Não foi possível atualizar o alerta deste veículo agora. Tente novamente em instantes.',
        detalhes: { operacao, veiculoId, tipo, mensagem },
      });
    }
  }

  /**
   * Faz a chamada com o token da base e, se a Lógica responder
   * `logado: false`, refaz o login UMA vez e repete.
   */
  private async comSessao<T extends RespostaComSessao>(
    base: BaseOrigin,
    operacao: string,
    chamar: (token: string) => Promise<{ data: unknown }>,
  ): Promise<T> {
    let token = await this.logicaAuth.obterTokenInicial(
      base,
      this.credenciais.logica(base).token,
    );
    let resposta = await this.medida<T>(base, operacao, () => chamar(token));

    if (resposta.logado === false) {
      this.logger.warn(
        `Sessão da Lógica recusada em ${operacao} (base=${base}); renovando o token.`,
      );
      token = await this.logicaAuth.renovarToken(base, token);
      resposta = await this.medida<T>(base, operacao, () => chamar(token));
      if (resposta.logado === false) {
        throw new IntegrationError({
          vendor: VENDOR,
          base,
          tipo: 'autenticacao',
          detalhes: { operacao },
        });
      }
    }
    return resposta;
  }

  /** Uma chamada: métrica de vendor e erro de transporte já classificado. */
  private async medida<T>(
    base: BaseOrigin,
    operacao: string,
    chamar: () => Promise<{ data: unknown }>,
  ): Promise<T> {
    let dados: unknown;
    try {
      const resposta = await medirVendor(
        { vendor: VENDOR, base, operacao },
        chamar,
        (erro) => (ehTimeout(erro) ? 'timeout' : 'erro'),
      );
      dados = resposta.data;
    } catch (erro) {
      throw new IntegrationError({
        vendor: VENDOR,
        base,
        tipo: ehTimeout(erro) ? 'timeout' : 'indisponivel',
        statusVendor: (erro as { response?: { status?: number } } | null)
          ?.response?.status,
        detalhes: { operacao },
        causa: erro,
      });
    }

    if (!dados || typeof dados !== 'object' || Array.isArray(dados)) {
      throw new IntegrationError({
        vendor: VENDOR,
        base,
        tipo: 'resposta_invalida',
        detalhes: { operacao },
      });
    }
    return dados as T;
  }
}
