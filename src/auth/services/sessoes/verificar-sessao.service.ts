import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { normalizarIp, sessaoEstaAtiva } from 'src/auth/domain/sessao-login';
import { SessaoLoginRepository } from 'src/auth/repositories/sessao-login.repository';
import { CacheService } from 'src/infra/cache/cache.service';
import { metricas } from 'src/infra/observability/metricas';

/**
 * Por quanto tempo o estado da sessão é servido do Redis sem ir ao banco.
 * Encerrar uma sessão apaga a chave na hora; o prazo só define de quanto em
 * quanto tempo a última atividade é gravada.
 */
export const SESSAO_CACHE_SEG = 300;

export const MSG_SESSAO_ENCERRADA =
  'Sua sessão foi encerrada. Faça login novamente.';

export function chaveDaSessao(sessaoId: string): string {
  return `sessao-login:${sessaoId}`;
}

interface EstadoEmCache {
  /** Dono da sessão. */
  u: number;
  /** Encerrada em (ms) ou null. */
  e: number | null;
  /** Expira em (ms). */
  x: number;
}

/**
 * Verificação da sessão a cada requisição autenticada (chamada pelo
 * `JwtStrategy` só para tokens com a claim `sid`).
 *
 * - sessão encerrada, inexistente ou de outro usuário → 401;
 * - a cada leitura no banco (no máximo uma a cada `SESSAO_CACHE_SEG` por
 *   sessão) grava a última atividade e o último IP;
 * - banco E cache fora → libera a requisição (decisão consciente: a queda
 *   do banco não derruba rotas que nem usam o banco, e o token continua
 *   assinado e dentro do prazo). Conta em
 *   `auth_sessao_verificacao_total{resultado="indisponivel"}`.
 */
@Injectable()
export class VerificarSessaoService {
  private readonly logger = new Logger(VerificarSessaoService.name);

  constructor(
    private readonly repositorio: SessaoLoginRepository,
    private readonly cache: CacheService,
  ) {}

  async verificar(
    sessaoId: string,
    contexto: { userId: number; base?: string | null; ip?: string | null },
  ): Promise<void> {
    let leitura: { valor: EstadoEmCache | null; fonte: string };
    try {
      leitura = await this.cache.obter<EstadoEmCache | null>({
        base: contexto.base ?? 'sem-base',
        chave: chaveDaSessao(sessaoId),
        recurso: 'sessao_login',
        ttlSeg: SESSAO_CACHE_SEG,
        carregar: async () => {
          const estado = await this.repositorio.estado(sessaoId);
          return estado
            ? {
                u: estado.userId,
                e: estado.encerradaEm?.getTime() ?? null,
                x: estado.expiraEm.getTime(),
              }
            : null;
        },
      });
    } catch (erro) {
      metricas.sessaoVerificacao.inc({ resultado: 'indisponivel' });
      this.logger.warn(
        `Sessão não verificada (banco e cache indisponíveis); requisição liberada: ${erro instanceof Error ? erro.message : String(erro)}`,
      );
      return;
    }

    const estado = leitura.valor;
    if (!estado || estado.u !== Number(contexto.userId)) {
      metricas.sessaoVerificacao.inc({ resultado: 'inexistente' });
      throw new UnauthorizedException(MSG_SESSAO_ENCERRADA);
    }

    const agora = new Date();
    const ativa = sessaoEstaAtiva(
      {
        userId: estado.u,
        encerradaEm: estado.e === null ? null : new Date(estado.e),
        expiraEm: new Date(estado.x),
      },
      agora,
    );
    if (!ativa) {
      metricas.sessaoVerificacao.inc({ resultado: 'encerrada' });
      throw new UnauthorizedException(MSG_SESSAO_ENCERRADA);
    }

    metricas.sessaoVerificacao.inc({ resultado: 'ativa' });
    if (leitura.fonte === 'origem') {
      await this.marcarAtividade(sessaoId, agora, normalizarIp(contexto.ip));
    }
  }

  /**
   * A última atividade é informação de apoio: falhar ao gravá-la não pode
   * recusar uma requisição válida. A falha fica contada na métrica
   * `auth_sessao_atividade_falha_total` e no log.
   */
  private async marcarAtividade(
    sessaoId: string,
    agora: Date,
    ip: string | null,
  ): Promise<void> {
    try {
      await this.repositorio.marcarAtividade(sessaoId, agora, ip);
    } catch (erro) {
      metricas.sessaoAtividadeFalha.inc();
      this.logger.warn(
        `Última atividade da sessão não gravada: ${erro instanceof Error ? erro.message : String(erro)}`,
      );
    }
  }
}
