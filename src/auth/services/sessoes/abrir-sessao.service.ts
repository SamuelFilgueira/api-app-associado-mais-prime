import { Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import {
  ContextoDeAcesso,
  OrigemDoLogin,
  expiracaoDaSessao,
  normalizarDispositivo,
  normalizarIp,
  normalizarUserAgent,
} from 'src/auth/domain/sessao-login';
import { SessaoLoginRepository } from 'src/auth/repositories/sessao-login.repository';
import { chaveDaSessao } from 'src/auth/services/sessoes/verificar-sessao.service';
import { CacheService } from 'src/infra/cache/cache.service';
import { metricas } from 'src/infra/observability/metricas';

/**
 * Abre a sessão de um login do app (CPF e senha, ou primeiro acesso) e grava
 * o evento no histórico. Devolve o id que vai no JWT (`sid`).
 *
 * Roda ANTES de assinar o token: se a gravação falhar, o login falha (o
 * token sem sessão registrada seria recusado pela verificação).
 */
@Injectable()
export class AbrirSessaoService {
  constructor(
    private readonly repositorio: SessaoLoginRepository,
    private readonly cache: CacheService,
  ) {}

  async abrir(dados: {
    userId: number;
    baseOrigin: string;
    origem: OrigemDoLogin;
    contexto?: ContextoDeAcesso | null;
  }): Promise<string> {
    const agora = new Date();
    const id = randomUUID();
    const userAgent = normalizarUserAgent(dados.contexto?.userAgent);

    const { substituidas } = await this.repositorio.abrir(
      {
        id,
        userId: dados.userId,
        baseOrigin: dados.baseOrigin,
        origem: dados.origem,
        dispositivo: normalizarDispositivo(
          dados.contexto?.dispositivo,
          userAgent,
        ),
        ip: normalizarIp(dados.contexto?.ip),
        userAgent,
        criadaEm: agora,
        expiraEm: expiracaoDaSessao(agora),
      },
      dados.origem === 'PRIMEIRO_ACESSO' ? 'PRIMEIRO_ACESSO' : 'LOGIN',
    );

    // Token da sessão substituída para de valer já, não no fim do cache.
    await Promise.all(
      substituidas.map((s) =>
        this.cache.invalidar(s.baseOrigin, chaveDaSessao(s.id)),
      ),
    );

    metricas.loginApp.inc({
      origem: dados.origem === 'PRIMEIRO_ACESSO' ? 'primeiro_acesso' : 'login',
      resultado: 'sucesso',
    });
    return id;
  }
}
