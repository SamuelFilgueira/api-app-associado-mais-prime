import { Injectable } from '@nestjs/common';
import {
  AtorDaTrocaDeSenha,
  ContextoDeAcesso,
  MotivoDeEncerramento,
  revogacaoNaTrocaDeSenha,
  descreverAtor,
  normalizarDispositivo,
  normalizarIp,
  normalizarUserAgent,
} from 'src/auth/domain/sessao-login';
import {
  Encerramento,
  SessaoEncerrada,
  SessaoLoginRepository,
} from 'src/auth/repositories/sessao-login.repository';
import { chaveDaSessao } from 'src/auth/services/sessoes/verificar-sessao.service';
import { CacheService } from 'src/infra/cache/cache.service';
import { DomainError } from 'src/shared/erros/erros';

export const SESSAO_NAO_ENCONTRADA = 'SESSAO_NAO_ENCONTRADA';

/**
 * Encerramento de sessões: logout do próprio aparelho, encerramento de outro
 * aparelho pelo associado e encerramento pelo painel. O token da sessão
 * encerrada é recusado já na próxima requisição (o cache da verificação é
 * apagado aqui).
 */
@Injectable()
export class EncerrarSessaoService {
  constructor(
    private readonly repositorio: SessaoLoginRepository,
    private readonly cache: CacheService,
  ) {}

  /**
   * Logout do aparelho que chamou. Token antigo (sem `sid`) não tem sessão
   * registrada: responde sem efeito, para o app sair do mesmo jeito.
   */
  async logout(
    userId: number,
    sessaoAtual: string | undefined,
    contexto: ContextoDeAcesso,
  ): Promise<{ encerrada: boolean }> {
    if (!sessaoAtual) return { encerrada: false };
    const encerradas = await this.repositorio.encerrar(
      userId,
      sessaoAtual,
      this.encerramento(
        'LOGOUT',
        descreverAtor({ tipo: 'associado', id: userId }),
        contexto,
      ),
    );
    await this.invalidar(encerradas);
    return { encerrada: encerradas.length > 0 };
  }

  /** O associado encerra uma sessão dele (de outro aparelho, em geral). */
  async encerrarDoAssociado(
    userId: number,
    sessaoId: string,
    sessaoAtual: string | undefined,
    contexto: ContextoDeAcesso,
  ): Promise<{ encerradas: number }> {
    const motivo: MotivoDeEncerramento =
      sessaoId === sessaoAtual ? 'LOGOUT' : 'ENCERRADA_PELO_ASSOCIADO';
    const encerradas = await this.repositorio.encerrar(
      userId,
      sessaoId,
      this.encerramento(
        motivo,
        descreverAtor({ tipo: 'associado', id: userId }),
        contexto,
      ),
    );
    if (encerradas.length === 0) throw naoEncontrada();
    await this.invalidar(encerradas);
    return { encerradas: encerradas.length };
  }

  /** "Sair dos outros aparelhos": todas menos a do token atual. */
  async encerrarOutras(
    userId: number,
    sessaoAtual: string | undefined,
    contexto: ContextoDeAcesso,
  ): Promise<{ encerradas: number }> {
    const encerradas = await this.repositorio.encerrarTodas(
      userId,
      sessaoAtual ?? null,
      this.encerramento(
        'ENCERRADA_PELO_ASSOCIADO',
        descreverAtor({ tipo: 'associado', id: userId }),
        contexto,
      ),
    );
    await this.invalidar(encerradas);
    return { encerradas: encerradas.length };
  }

  /** Painel: encerra uma sessão do associado, ou todas (`sessaoId` nulo). */
  async encerrarPeloPainel(
    admin: { id: number; doPainel: boolean },
    userId: number,
    sessaoId: string | null,
    contexto: ContextoDeAcesso,
  ): Promise<{ encerradas: number }> {
    const encerramento = this.encerramento(
      'ENCERRADA_PELO_PAINEL',
      descreverAtor({
        tipo: admin.doPainel ? 'painel' : 'admin-app',
        id: admin.id,
      }),
      // O retrato do evento é o de quem encerrou (o painel), sem o
      // dispositivo do app.
      { ip: contexto.ip, userAgent: contexto.userAgent },
    );
    const encerradas = sessaoId
      ? await this.repositorio.encerrar(userId, sessaoId, encerramento)
      : await this.repositorio.encerrarTodas(userId, null, encerramento);
    if (sessaoId && encerradas.length === 0) throw naoEncontrada();
    await this.invalidar(encerradas);
    return { encerradas: encerradas.length };
  }

  /**
   * Troca de senha (`PATCH /associado/:id/password`): o próprio associado
   * mantém a sessão do aparelho que trocou e perde as outras; painel e ADMIN
   * derrubam todas. Regra em `revogacaoNaTrocaDeSenha`.
   *
   * Chamada ANTES de gravar a senha nova: se falhar, a senha não muda e o
   * erro chega ao chamador (pode repetir). O contrário deixaria a senha
   * trocada com os aparelhos antigos ainda conectados.
   */
  async aposTrocaDeSenha(
    userId: number,
    ator: AtorDaTrocaDeSenha | null | undefined,
    contexto: ContextoDeAcesso,
  ): Promise<{ encerradas: number }> {
    const regra = revogacaoNaTrocaDeSenha(userId, ator);
    const encerradas = await this.repositorio.encerrarTodas(
      userId,
      regra.manter,
      this.encerramento(regra.motivo, regra.ator, {
        ip: contexto.ip,
        userAgent: contexto.userAgent,
      }),
    );
    await this.invalidar(encerradas);
    return { encerradas: encerradas.length };
  }

  private encerramento(
    motivo: MotivoDeEncerramento,
    ator: string,
    contexto: ContextoDeAcesso,
  ): Encerramento {
    const userAgent = normalizarUserAgent(contexto.userAgent);
    return {
      motivo,
      ator,
      agora: new Date(),
      retrato: {
        ip: normalizarIp(contexto.ip),
        userAgent,
        dispositivo: contexto.dispositivo
          ? normalizarDispositivo(contexto.dispositivo, userAgent)
          : null,
      },
    };
  }

  private async invalidar(encerradas: SessaoEncerrada[]): Promise<void> {
    await Promise.all(
      encerradas.map((s) =>
        this.cache.invalidar(s.baseOrigin, chaveDaSessao(s.id)),
      ),
    );
  }
}

function naoEncontrada(): DomainError {
  return new DomainError(
    SESSAO_NAO_ENCONTRADA,
    'Sessão não encontrada ou já encerrada',
    { status: 404 },
  );
}
