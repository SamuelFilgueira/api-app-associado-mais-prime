import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/database/prisma.service';
import type {
  BuscaInterpretada,
  DadosDoIndicado,
  OrigemDaIndicacao,
} from 'src/indicacao/domain/indicacao';

/** Associado que indica (o dono do código). */
export interface Indicador {
  id: number;
  nome: string;
  cpf: string | null;
  baseOrigin: string | null;
  ativo: boolean;
}

export interface NovaIndicacao extends DadosDoIndicado {
  indicador: Pick<Indicador, 'id' | 'nome' | 'cpf'>;
  indicadorCodigo: string;
  baseOrigin: string;
  origem: OrigemDaIndicacao;
  ip: string | null;
  userAgent: string | null;
  criadoEm: Date;
}

export interface FiltroDeIndicacoes {
  busca: BuscaInterpretada | null;
  /** Código de indicação inteiro ou só o começo. */
  codigo: string | null;
  origem: OrigemDaIndicacao | null;
}

/** O id interno de quem indicou fica de fora: o painel trabalha pelo código. */
const CAMPOS_DO_PAINEL = {
  id: true,
  origem: true,
  baseOrigin: true,
  nome: true,
  telefone: true,
  placa: true,
  email: true,
  indicadorCodigo: true,
  indicadorNome: true,
  indicadorCpf: true,
  criadoEm: true,
} satisfies Prisma.IndicacaoSelect;

export type IndicacaoDoPainel = Prisma.IndicacaoGetPayload<{
  select: typeof CAMPOS_DO_PAINEL;
}>;

function ehViolacaoDeUnico(erro: unknown): boolean {
  return (
    erro instanceof Prisma.PrismaClientKnownRequestError &&
    erro.code === 'P2002'
  );
}

const CAMPOS_DO_INDICADOR = {
  id: true,
  name: true,
  cpf: true,
  baseOrigin: true,
  isActive: true,
} satisfies Prisma.userSelect;

function paraIndicador(
  usuario: Prisma.userGetPayload<{ select: typeof CAMPOS_DO_INDICADOR }>,
): Indicador {
  return {
    id: usuario.id,
    nome: usuario.name,
    cpf: usuario.cpf,
    baseOrigin: usuario.baseOrigin,
    ativo: usuario.isActive,
  };
}

@Injectable()
export class IndicacaoRepository {
  constructor(private readonly prisma: PrismaService) {}

  async indicador(id: number): Promise<Indicador | null> {
    const usuario = await this.prisma.user.findUnique({
      where: { id },
      select: CAMPOS_DO_INDICADOR,
    });
    return usuario ? paraIndicador(usuario) : null;
  }

  /** Dono de um código de indicação. */
  async indicadorPorCodigo(codigo: string): Promise<Indicador | null> {
    const dono = await this.prisma.codigoDeIndicacao.findUnique({
      where: { codigo },
      select: { userId: true },
    });
    return dono ? this.indicador(dono.userId) : null;
  }

  async codigoDoAssociado(userId: number): Promise<string | null> {
    const linha = await this.prisma.codigoDeIndicacao.findUnique({
      where: { userId },
      select: { codigo: true },
    });
    return linha?.codigo ?? null;
  }

  /**
   * Grava o código do associado e devolve o que ficou valendo. Os dois
   * índices únicos decidem as corridas:
   * - o associado já tem código (duas telas abertas ao mesmo tempo) →
   *   devolve o código que já existia, nunca um segundo;
   * - o código sorteado já é de outro associado → `null`, e quem chamou
   *   sorteia de novo.
   */
  async reservarCodigo(userId: number, codigo: string): Promise<string | null> {
    try {
      await this.prisma.codigoDeIndicacao.create({ data: { userId, codigo } });
      return codigo;
    } catch (erro) {
      if (!ehViolacaoDeUnico(erro)) throw erro;
      return this.codigoDoAssociado(userId);
    }
  }

  async criar(nova: NovaIndicacao): Promise<{ id: number }> {
    return this.prisma.indicacao.create({
      data: {
        indicadorCodigo: nova.indicadorCodigo,
        indicadorId: nova.indicador.id,
        indicadorNome: nova.indicador.nome,
        indicadorCpf: nova.indicador.cpf,
        baseOrigin: nova.baseOrigin,
        origem: nova.origem,
        nome: nova.nome,
        telefone: nova.telefone,
        placa: nova.placa,
        email: nova.email,
        ipAddress: nova.ip,
        userAgent: nova.userAgent?.slice(0, 500) ?? null,
        criadoEm: nova.criadoEm,
      },
      select: { id: true },
    });
  }

  async listar(
    filtro: FiltroDeIndicacoes,
    pular: number,
    quantidade: number,
  ): Promise<{ total: number; itens: IndicacaoDoPainel[] }> {
    const where = filtroDoPainel(filtro);
    const [total, itens] = await Promise.all([
      this.prisma.indicacao.count({ where }),
      this.prisma.indicacao.findMany({
        where,
        orderBy: [{ criadoEm: 'desc' }, { id: 'desc' }],
        skip: pular,
        take: quantidade,
        select: CAMPOS_DO_PAINEL,
      }),
    ]);
    return { total, itens };
  }
}

/**
 * Filtro do painel. A busca livre casa com qualquer um dos campos; os
 * filtros de código e de origem se somam a ela. A collation da tabela
 * (`utf8mb4_unicode_ci`) já ignora maiúsculas e acentos no `contains`.
 */
function filtroDoPainel(
  filtro: FiltroDeIndicacoes,
): Prisma.IndicacaoWhereInput {
  const { busca } = filtro;
  const alternativas: Prisma.IndicacaoWhereInput[] = busca
    ? [
        { nome: { contains: busca.texto } },
        { indicadorNome: { contains: busca.texto } },
        ...(busca.placa ? [{ placa: { contains: busca.placa } }] : []),
        ...(busca.telefone ? [{ telefone: { contains: busca.telefone } }] : []),
        ...(busca.cpf ? [{ indicadorCpf: busca.cpf }] : []),
        ...(busca.codigo ? [{ indicadorCodigo: busca.codigo }] : []),
      ]
    : [];

  return {
    ...(filtro.codigo
      ? { indicadorCodigo: { startsWith: filtro.codigo } }
      : {}),
    ...(filtro.origem ? { origem: filtro.origem } : {}),
    ...(alternativas.length > 0 ? { OR: alternativas } : {}),
  };
}
