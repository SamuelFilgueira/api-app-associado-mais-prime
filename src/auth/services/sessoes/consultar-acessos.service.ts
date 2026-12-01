import { Injectable } from '@nestjs/common';
import { paginar } from 'src/auth/domain/sessao-login';
import {
  SessaoLoginRepository,
  SessaoPublica,
} from 'src/auth/repositories/sessao-login.repository';

export interface SessaoAtivaResposta extends SessaoPublica {
  /** É a sessão do token que fez a consulta. */
  atual: boolean;
}

/** Leituras: sessões ativas (logins abertos, por aparelho) e histórico. */
@Injectable()
export class ConsultarAcessosService {
  constructor(private readonly repositorio: SessaoLoginRepository) {}

  async sessoesAtivas(
    userId: number,
    sessaoAtual?: string,
  ): Promise<{ total: number; sessoes: SessaoAtivaResposta[] }> {
    const sessoes = await this.repositorio.listarAtivas(userId, new Date());
    return {
      total: sessoes.length,
      sessoes: sessoes.map((s) => ({ ...s, atual: s.id === sessaoAtual })),
    };
  }

  async historico(userId: number, pagina?: unknown, porPagina?: unknown) {
    const p = paginar(pagina, porPagina);
    const { total, itens } = await this.repositorio.listarEventos(
      userId,
      p.pular,
      p.porPagina,
    );
    return { pagina: p.pagina, porPagina: p.porPagina, total, itens };
  }
}
