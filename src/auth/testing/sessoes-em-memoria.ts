import type {
  Encerramento,
  NovaSessao,
  NovoEvento,
  SessaoEncerrada,
  SessaoLoginRepository,
  SessaoPublica,
} from 'src/auth/repositories/sessao-login.repository';
import type { TipoEventoDeAcesso } from 'src/auth/domain/sessao-login';

interface SessaoGuardada extends SessaoPublica {
  userId: number;
  baseOrigin: string;
}

interface EventoGuardado {
  id: number;
  userId: number;
  sessaoId: string | null;
  tipo: string;
  motivo: string | null;
  ator: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  dispositivoId: string | null;
  dispositivoModelo: string | null;
  plataforma: string | null;
  versaoSistema: string | null;
  versaoApp: string | null;
  criadoEm: Date;
}

/**
 * Dublê do `SessaoLoginRepository` para testes de unidade e de segurança:
 * mesma semântica (encerramento só de sessão aberta, um evento por sessão
 * encerrada, substituição no mesmo dispositivo). A concorrência e os
 * índices reais são cobertos em `test/integracao/sessao-login.integration-spec.ts`.
 */
export class SessoesEmMemoria {
  readonly sessoes = new Map<string, SessaoGuardada>();
  readonly eventos: EventoGuardado[] = [];
  /** CPF → id de usuário existente. */
  readonly usuarios = new Map<string, number>();
  /** Quando `true`, toda operação rejeita — simula o banco fora do ar. */
  fora = false;
  private proximoEvento = 1;

  comoRepositorio(): SessaoLoginRepository {
    return this as unknown as SessaoLoginRepository;
  }

  abrir(
    sessao: NovaSessao,
    tipoDoEvento: Extract<TipoEventoDeAcesso, 'LOGIN' | 'PRIMEIRO_ACESSO'>,
  ): Promise<{ substituidas: SessaoEncerrada[] }> {
    return this.executar(() => {
      const substituidas = sessao.dispositivo.dispositivoId
        ? this.encerrarOnde(
            (s) =>
              s.userId === sessao.userId &&
              s.dispositivoId === sessao.dispositivo.dispositivoId &&
              this.ativa(s, sessao.criadaEm),
            {
              motivo: 'SUBSTITUIDA_NO_MESMO_DISPOSITIVO',
              ator: `associado:${sessao.userId}`,
              agora: sessao.criadaEm,
              retrato: {
                ip: sessao.ip,
                userAgent: sessao.userAgent,
                dispositivo: sessao.dispositivo,
              },
            },
            sessao.userId,
          )
        : [];
      const d = sessao.dispositivo;
      this.sessoes.set(sessao.id, {
        id: sessao.id,
        userId: sessao.userId,
        baseOrigin: sessao.baseOrigin,
        origem: sessao.origem,
        dispositivoId: d.dispositivoId,
        dispositivoNome: d.nome,
        dispositivoModelo: d.modelo,
        fabricante: d.fabricante,
        plataforma: d.plataforma,
        versaoSistema: d.versaoSistema,
        versaoApp: d.versaoApp,
        ipCriacao: sessao.ip,
        userAgent: sessao.userAgent,
        criadaEm: sessao.criadaEm,
        expiraEm: sessao.expiraEm,
        ultimaAtividadeEm: sessao.criadaEm,
        ultimoIp: sessao.ip,
        encerradaEm: null,
        motivoEncerramento: null,
        encerradaPor: null,
      });
      this.gravarEvento({
        userId: sessao.userId,
        sessaoId: sessao.id,
        tipo: tipoDoEvento,
        criadoEm: sessao.criadaEm,
        ip: sessao.ip,
        userAgent: sessao.userAgent,
        dispositivo: sessao.dispositivo,
      });
      return { substituidas };
    });
  }

  registrarEvento(evento: NovoEvento): Promise<void> {
    return this.executar(() => {
      this.gravarEvento(evento);
    });
  }

  idDoUsuarioPorCpf(cpf: string): Promise<number | null> {
    return this.executar(() => this.usuarios.get(cpf) ?? null);
  }

  estado(id: string) {
    return this.executar(() => {
      const s = this.sessoes.get(id);
      return s
        ? { userId: s.userId, encerradaEm: s.encerradaEm, expiraEm: s.expiraEm }
        : null;
    });
  }

  marcarAtividade(id: string, agora: Date, ip: string | null): Promise<void> {
    return this.executar(() => {
      const s = this.sessoes.get(id);
      if (!s || s.encerradaEm) return;
      s.ultimaAtividadeEm = agora;
      if (ip) s.ultimoIp = ip;
    });
  }

  listarAtivas(userId: number, agora: Date): Promise<SessaoPublica[]> {
    return this.executar(() =>
      [...this.sessoes.values()]
        .filter((s) => s.userId === userId && this.ativa(s, agora))
        .sort(
          (a, b) =>
            b.ultimaAtividadeEm.getTime() - a.ultimaAtividadeEm.getTime(),
        )
        .map(({ userId: _u, baseOrigin: _b, ...publica }) => publica),
    );
  }

  listarEventos(userId: number, pular: number, quantidade: number) {
    return this.executar(() => {
      const doUsuario = this.eventos
        .filter((e) => e.userId === userId)
        .sort(
          (a, b) => b.criadoEm.getTime() - a.criadoEm.getTime() || b.id - a.id,
        );
      return {
        total: doUsuario.length,
        itens: doUsuario
          .slice(pular, pular + quantidade)
          .map(({ userId: _u, ...evento }) => evento),
      };
    });
  }

  encerrar(
    userId: number,
    sessaoId: string,
    encerramento: Encerramento,
  ): Promise<SessaoEncerrada[]> {
    return this.executar(() =>
      this.encerrarOnde(
        (s) =>
          s.id === sessaoId &&
          s.userId === userId &&
          this.ativa(s, encerramento.agora),
        encerramento,
        userId,
      ),
    );
  }

  encerrarTodas(
    userId: number,
    excetoId: string | null,
    encerramento: Encerramento,
  ): Promise<SessaoEncerrada[]> {
    return this.executar(() =>
      this.encerrarOnde(
        (s) =>
          s.userId === userId &&
          s.id !== excetoId &&
          this.ativa(s, encerramento.agora),
        encerramento,
        userId,
      ),
    );
  }

  private encerrarOnde(
    filtro: (s: SessaoGuardada) => boolean,
    encerramento: Encerramento,
    userId: number,
  ): SessaoEncerrada[] {
    const encerradas: SessaoEncerrada[] = [];
    for (const s of this.sessoes.values()) {
      if (!filtro(s)) continue;
      s.encerradaEm = encerramento.agora;
      s.motivoEncerramento = encerramento.motivo;
      s.encerradaPor = encerramento.ator;
      encerradas.push({ id: s.id, baseOrigin: s.baseOrigin });
      this.gravarEvento({
        userId,
        sessaoId: s.id,
        tipo: encerramento.motivo === 'LOGOUT' ? 'LOGOUT' : 'SESSAO_ENCERRADA',
        motivo: encerramento.motivo,
        ator: encerramento.ator,
        criadoEm: encerramento.agora,
        ...encerramento.retrato,
      });
    }
    return encerradas;
  }

  private ativa(s: SessaoGuardada, agora: Date): boolean {
    return s.encerradaEm === null && s.expiraEm.getTime() > agora.getTime();
  }

  private gravarEvento(evento: NovoEvento): void {
    this.eventos.push({
      id: this.proximoEvento++,
      userId: evento.userId,
      sessaoId: evento.sessaoId ?? null,
      tipo: evento.tipo,
      motivo: evento.motivo ?? null,
      ator: evento.ator ?? null,
      ipAddress: evento.ip,
      userAgent: evento.userAgent,
      dispositivoId: evento.dispositivo?.dispositivoId ?? null,
      dispositivoModelo: evento.dispositivo?.modelo ?? null,
      plataforma: evento.dispositivo?.plataforma ?? null,
      versaoSistema: evento.dispositivo?.versaoSistema ?? null,
      versaoApp: evento.dispositivo?.versaoApp ?? null,
      criadoEm: evento.criadoEm,
    });
  }

  private async executar<T>(fn: () => T): Promise<T> {
    await Promise.resolve();
    if (this.fora) throw new Error('banco fora do ar (simulado)');
    return fn();
  }
}
