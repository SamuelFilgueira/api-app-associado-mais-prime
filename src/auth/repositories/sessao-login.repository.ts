import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/database/prisma.service';
import type {
  DispositivoNormalizado,
  MotivoDeEncerramento,
  OrigemDoLogin,
  TipoEventoDeAcesso,
} from 'src/auth/domain/sessao-login';

export interface NovaSessao {
  id: string;
  userId: number;
  baseOrigin: string;
  origem: OrigemDoLogin;
  dispositivo: DispositivoNormalizado;
  ip: string | null;
  userAgent: string | null;
  criadaEm: Date;
  expiraEm: Date;
}

export interface RetratoDoAcesso {
  ip: string | null;
  userAgent: string | null;
  dispositivo: Pick<
    DispositivoNormalizado,
    'dispositivoId' | 'modelo' | 'plataforma' | 'versaoSistema' | 'versaoApp'
  > | null;
}

export interface NovoEvento extends RetratoDoAcesso {
  userId: number;
  sessaoId?: string | null;
  tipo: TipoEventoDeAcesso;
  motivo?: MotivoDeEncerramento | null;
  ator?: string | null;
  criadoEm: Date;
}

export interface Encerramento {
  motivo: MotivoDeEncerramento;
  /** `associado:<id>` ou `painel:<id>`. */
  ator: string;
  agora: Date;
  /** Retrato de quem pediu o encerramento (vai para o histórico). */
  retrato: RetratoDoAcesso;
}

/** Sessão encerrada: o id e a base (para invalidar o cache da verificação). */
export interface SessaoEncerrada {
  id: string;
  baseOrigin: string;
}

const CAMPOS_PUBLICOS = {
  id: true,
  origem: true,
  dispositivoId: true,
  dispositivoNome: true,
  dispositivoModelo: true,
  fabricante: true,
  plataforma: true,
  versaoSistema: true,
  versaoApp: true,
  ipCriacao: true,
  userAgent: true,
  criadaEm: true,
  expiraEm: true,
  ultimaAtividadeEm: true,
  ultimoIp: true,
  encerradaEm: true,
  motivoEncerramento: true,
  encerradaPor: true,
} satisfies Prisma.SessaoLoginSelect;

export type SessaoPublica = Prisma.SessaoLoginGetPayload<{
  select: typeof CAMPOS_PUBLICOS;
}>;

/**
 * Sessões de login e histórico de acessos. Toda mudança de estado de sessão
 * é `updateMany` com `encerradaEm IS NULL` no `WHERE`: quem não ganhou a
 * transição não grava evento repetido.
 */
@Injectable()
export class SessaoLoginRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Abre a sessão e grava o evento de login na mesma transação. Com
   * `dispositivoId`, encerra antes as sessões ativas do mesmo usuário naquele
   * aparelho (reinstalação, novo login): elas não voltam a ser usadas.
   */
  async abrir(
    sessao: NovaSessao,
    tipoDoEvento: Extract<TipoEventoDeAcesso, 'LOGIN' | 'PRIMEIRO_ACESSO'>,
  ): Promise<{ substituidas: SessaoEncerrada[] }> {
    return this.prisma.$transaction(async (tx) => {
      const substituidas = sessao.dispositivo.dispositivoId
        ? await this.encerrarEmTx(
            tx,
            {
              userId: sessao.userId,
              dispositivoId: sessao.dispositivo.dispositivoId,
              ...ativas(sessao.criadaEm),
            },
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
      await tx.sessaoLogin.create({
        data: {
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
        },
      });

      await tx.acessoContaLog.create({
        data: dadosDoEvento({
          userId: sessao.userId,
          sessaoId: sessao.id,
          tipo: tipoDoEvento,
          criadoEm: sessao.criadaEm,
          ip: sessao.ip,
          userAgent: sessao.userAgent,
          dispositivo: sessao.dispositivo,
        }),
      });

      return { substituidas };
    });
  }

  async registrarEvento(evento: NovoEvento): Promise<void> {
    await this.prisma.acessoContaLog.create({ data: dadosDoEvento(evento) });
  }

  async idDoUsuarioPorCpf(cpf: string): Promise<number | null> {
    const usuario = await this.prisma.user.findUnique({
      where: { cpf },
      select: { id: true },
    });
    return usuario?.id ?? null;
  }

  /** O que a verificação por requisição precisa (sem dados pessoais). */
  async estado(id: string): Promise<{
    userId: number;
    encerradaEm: Date | null;
    expiraEm: Date;
  } | null> {
    return this.prisma.sessaoLogin.findUnique({
      where: { id },
      select: { userId: true, encerradaEm: true, expiraEm: true },
    });
  }

  /** Marca atividade só em sessão ainda aberta. */
  async marcarAtividade(id: string, agora: Date, ip: string | null) {
    await this.prisma.sessaoLogin.updateMany({
      where: { id, encerradaEm: null },
      data: { ultimaAtividadeEm: agora, ...(ip ? { ultimoIp: ip } : {}) },
    });
  }

  async listarAtivas(userId: number, agora: Date): Promise<SessaoPublica[]> {
    return this.prisma.sessaoLogin.findMany({
      where: { userId, ...ativas(agora) },
      select: CAMPOS_PUBLICOS,
      orderBy: { ultimaAtividadeEm: 'desc' },
    });
  }

  async listarEventos(userId: number, pular: number, quantidade: number) {
    const [total, itens] = await Promise.all([
      this.prisma.acessoContaLog.count({ where: { userId } }),
      this.prisma.acessoContaLog.findMany({
        where: { userId },
        orderBy: [{ criadoEm: 'desc' }, { id: 'desc' }],
        skip: pular,
        take: quantidade,
        select: {
          id: true,
          sessaoId: true,
          tipo: true,
          motivo: true,
          ator: true,
          ipAddress: true,
          userAgent: true,
          dispositivoId: true,
          dispositivoModelo: true,
          plataforma: true,
          versaoSistema: true,
          versaoApp: true,
          criadoEm: true,
        },
      }),
    ]);
    return { total, itens };
  }

  /** Encerra UMA sessão do usuário. Vazio se não existe ou já estava encerrada. */
  async encerrar(
    userId: number,
    sessaoId: string,
    encerramento: Encerramento,
  ): Promise<SessaoEncerrada[]> {
    return this.prisma.$transaction((tx) =>
      this.encerrarEmTx(
        tx,
        { userId, id: sessaoId, ...ativas(encerramento.agora) },
        encerramento,
        userId,
      ),
    );
  }

  /** Encerra todas as sessões ativas do usuário, exceto `excetoId`. */
  async encerrarTodas(
    userId: number,
    excetoId: string | null,
    encerramento: Encerramento,
  ): Promise<SessaoEncerrada[]> {
    return this.prisma.$transaction((tx) =>
      this.encerrarEmTx(
        tx,
        {
          userId,
          ...ativas(encerramento.agora),
          ...(excetoId ? { id: { not: excetoId } } : {}),
        },
        encerramento,
        userId,
      ),
    );
  }

  /**
   * Lê as candidatas, encerra com a condição no `WHERE` e grava um evento por
   * sessão encerrada. Com duas chamadas concorrentes, a segunda encontra
   * `encerradaEm` preenchido e não conta a sessão de novo.
   */
  private async encerrarEmTx(
    tx: Prisma.TransactionClient,
    filtro: Prisma.SessaoLoginWhereInput,
    encerramento: Encerramento,
    userId: number,
  ): Promise<SessaoEncerrada[]> {
    const candidatas = await tx.sessaoLogin.findMany({
      where: filtro,
      select: { id: true, baseOrigin: true },
    });

    const encerradas: SessaoEncerrada[] = [];
    for (const sessao of candidatas) {
      const { count } = await tx.sessaoLogin.updateMany({
        where: { id: sessao.id, encerradaEm: null },
        data: {
          encerradaEm: encerramento.agora,
          motivoEncerramento: encerramento.motivo,
          encerradaPor: encerramento.ator,
        },
      });
      if (count === 0) continue;
      encerradas.push(sessao);
      await tx.acessoContaLog.create({
        data: dadosDoEvento({
          userId,
          sessaoId: sessao.id,
          tipo:
            encerramento.motivo === 'LOGOUT' ? 'LOGOUT' : 'SESSAO_ENCERRADA',
          motivo: encerramento.motivo,
          ator: encerramento.ator,
          criadoEm: encerramento.agora,
          ...encerramento.retrato,
        }),
      });
    }
    return encerradas;
  }
}

function ativas(agora: Date): Prisma.SessaoLoginWhereInput {
  return { encerradaEm: null, expiraEm: { gt: agora } };
}

function dadosDoEvento(
  evento: NovoEvento,
): Prisma.AcessoContaLogUncheckedCreateInput {
  return {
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
  };
}
