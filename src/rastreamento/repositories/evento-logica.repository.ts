import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/database/prisma.service';
import {
  EVENTO_LOGICA_IGNICAO_DESLIGADA,
  EVENTO_LOGICA_IGNICAO_LIGADA,
  EventoLogica,
  UltimoEventoLogica,
  eventoCanonicoLogica,
  tipoDoEventoCanonico,
} from 'src/rastreamento/domain/evento-logica';
import type { EventoRegistrado } from 'src/rastreamento/repositories/evento-webhook.repository';

/** Valor de `VehicleWebhookEvent.provider` das linhas deste repositório. */
export const PROVIDER_LOGICA = 'LOGICA';

function ehViolacaoDeUnicidade(erro: unknown): boolean {
  return (erro as { code?: unknown } | null)?.code === 'P2002';
}

/**
 * Eventos do webhook da Lógica em `VehicleWebhookEvent`, a mesma tabela dos
 * eventos da M7 — sem nenhuma coluna nova. O que separa os dois:
 *
 *  - `provider = 'LOGICA'` em toda linha daqui, e toda leitura daqui filtra
 *    por ele;
 *  - `evento` canônico com prefixo (`LOGICA:IGNICAO_LIGADA`), que nunca
 *    coincide com o texto da M7 — a consulta da M7 pelo último evento
 *    processado (mesmo chassi, mesmo `evento`) não enxerga estas linhas;
 *  - `tipoevento` fica `null` (o código numérico é da M7).
 *
 * O payload é gravado inteiro, como objeto JSON, e `receivedAt` é o instante
 * da chegada carimbado na rota — o payload não traz data.
 */
@Injectable()
export class EventoLogicaRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Grava o evento. Se o hash já existe (nova tentativa do mesmo job),
   * devolve a linha existente. Qualquer outro erro de banco propaga.
   */
  async registrar(
    evento: EventoLogica,
    chassi: string,
    payload: unknown,
  ): Promise<EventoRegistrado> {
    try {
      const criado = await this.prisma.vehicleWebhookEvent.create({
        data: {
          chassi: chassi.slice(0, 100),
          evento: eventoCanonicoLogica(evento.tipo),
          tipoevento: null,
          provider: PROVIDER_LOGICA,
          payload: payload as Prisma.InputJsonValue,
          receivedAt: new Date(evento.recebidoEm),
          eventoHash: evento.hash,
        },
        select: { id: true },
      });
      return { id: criado.id, novo: true, processado: false };
    } catch (erro) {
      if (!ehViolacaoDeUnicidade(erro)) throw erro;
    }

    const existente = await this.prisma.vehicleWebhookEvent.findUnique({
      where: { eventoHash: evento.hash },
      select: { id: true, processed: true },
    });
    if (!existente) {
      throw new Error(
        `Evento ${evento.hash} em conflito de unicidade, mas não encontrado`,
      );
    }
    return { id: existente.id, novo: false, processado: existente.processed };
  }

  /**
   * Último evento de ignição já tratado para o veículo (qualquer dos dois
   * tipos). `null` se ainda não houve nenhum.
   */
  async ultimoProcessado(chassi: string): Promise<UltimoEventoLogica | null> {
    const ultimo = await this.prisma.vehicleWebhookEvent.findFirst({
      where: {
        provider: PROVIDER_LOGICA,
        chassi,
        processed: true,
        evento: {
          in: [EVENTO_LOGICA_IGNICAO_LIGADA, EVENTO_LOGICA_IGNICAO_DESLIGADA],
        },
      },
      orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
      select: { evento: true, receivedAt: true },
    });
    const tipo = ultimo ? tipoDoEventoCanonico(ultimo.evento) : null;
    return ultimo && tipo
      ? { tipo, recebidoEm: ultimo.receivedAt.getTime() }
      : null;
  }

  /** `false` se outra execução já tinha marcado. */
  async marcarProcessado(id: number): Promise<boolean> {
    const { count } = await this.prisma.vehicleWebhookEvent.updateMany({
      where: { id, provider: PROVIDER_LOGICA, processed: false },
      data: { processed: true },
    });
    return count === 1;
  }
}
