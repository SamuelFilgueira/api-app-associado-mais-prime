import { createHash } from 'crypto';

/**
 * Regra pura do webhook da Lógica Soluções (alertas de telemetria): o que
 * identifica um evento, como a placa é comparada e quando uma entrega é
 * reenvio ou chegou fora de ordem.
 *
 * O payload NÃO traz chassi, data do evento nem id da ocorrência. Por isso:
 *  - o veículo é identificado pelo `veiculoId` da Lógica (a placa é reserva);
 *  - o instante do evento é o da CHEGADA (`recebidoEm`, carimbado na rota);
 *  - o hash identifica a ENTREGA; o reenvio da Lógica é reconhecido depois,
 *    pela janela de `decidirEventoLogica`.
 */

export type TipoDeEventoLogica = 'IGNICAO_LIGADA' | 'IGNICAO_DESLIGADA';

/** Valor da coluna `evento` das linhas da Lógica em `VehicleWebhookEvent`. */
export const EVENTO_LOGICA_IGNICAO_LIGADA = 'LOGICA:IGNICAO_LIGADA';
export const EVENTO_LOGICA_IGNICAO_DESLIGADA = 'LOGICA:IGNICAO_DESLIGADA';
/** Alerta que não é de ignição (ou cujo tipo não deu para confirmar). */
export const EVENTO_LOGICA_NAO_RECONHECIDO = 'LOGICA:NAO_RECONHECIDO';

/**
 * Mesmo tipo de evento, para o mesmo veículo, dentro desta janela é tratado
 * como reenvio da Lógica. Entre duas "ignição ligada" de verdade há sempre
 * uma "desligada", então a janela não esconde evento real.
 */
export const JANELA_DE_REENVIO_MS = 60_000;

export interface EventoLogica {
  /** Id do veículo na Lógica; `null` se o item não trouxe um número. */
  veiculoId: number | null;
  /** Placa como veio (`vehiclePlate`), sem espaços nas pontas. */
  placa: string | null;
  /** `null` quando o alerta não é de ignição ou os campos divergem. */
  tipo: TipoDeEventoLogica | null;
  /** Instante em que a entrega chegou, em ms. */
  recebidoEm: number;
  /** SHA-256 (hex) que identifica esta entrega deste item. */
  hash: string;
}

function sha256(conteudo: string): string {
  return createHash('sha256').update(conteudo).digest('hex');
}

/** Maiúsculas, sem acento: "Ignição" e "IGNICAO" viram o mesmo texto. */
function semAcento(valor: unknown): string {
  if (typeof valor !== 'string') return '';
  return valor.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
}

/** Tipo pelo texto livre: "desligada" antes de "ligada" (uma contém a outra). */
function tipoPeloTexto(texto: string): TipoDeEventoLogica | null {
  const compacto = texto.replace(/[^A-Z]/g, '');
  if (compacto.includes('IGNICAODESLIGADA')) return 'IGNICAO_DESLIGADA';
  if (compacto.includes('IGNICAOLIGADA')) return 'IGNICAO_LIGADA';
  return null;
}

/**
 * Tipo do evento. Vale o primeiro trecho de `generalInstructions` (os "Dados
 * extras" cadastrados no alerta, ex.: `IGNICAO_LIGADA|MAIS_PRIME`), conferido
 * com o texto de `event` (ex.: `ABC1D23:IGNIÇÃO LIGADA`). Se os dois existem
 * e dizem coisas diferentes, o alerta foi cadastrado errado: sem tipo, sem
 * push. Se só um existe, vale ele.
 */
export function classificarEventoLogica(
  generalInstructions: unknown,
  event: unknown,
): TipoDeEventoLogica | null {
  const pelasInstrucoes = tipoPeloTexto(
    semAcento(generalInstructions).split('|')[0],
  );
  const peloEvento = tipoPeloTexto(semAcento(event));

  if (pelasInstrucoes && peloEvento) {
    return pelasInstrucoes === peloEvento ? pelasInstrucoes : null;
  }
  return pelasInstrucoes ?? peloEvento;
}

function inteiroPositivo(valor: unknown): number | null {
  const n =
    typeof valor === 'string' && valor.trim() !== '' ? Number(valor) : valor;
  return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : null;
}

function textoOuNulo(valor: unknown): string | null {
  return typeof valor === 'string' && valor.trim() ? valor.trim() : null;
}

/**
 * Lê o payload do webhook: um evento por item de `data`. Nunca lança —
 * payload fora do formato devolve lista vazia (nada a gravar nem a notificar).
 */
export function extrairEventosLogica(
  payload: unknown,
  recebidoEm: number,
): EventoLogica[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return [];
  }
  const corpo = payload as Record<string, unknown>;
  if (!Array.isArray(corpo.data)) return [];

  const tipo = classificarEventoLogica(corpo.generalInstructions, corpo.event);

  return corpo.data
    .map((item, indice): EventoLogica | null => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
      const veiculo = item as Record<string, unknown>;
      const veiculoId = inteiroPositivo(veiculo.veiculoId);
      const placa = textoOuNulo(veiculo.vehiclePlate);
      if (veiculoId === null && placa === null) return null;

      return {
        veiculoId,
        placa,
        tipo,
        recebidoEm,
        hash: sha256(
          [
            'logica',
            veiculoId ?? `placa:${normalizarPlaca(placa)}`,
            tipo ?? 'nao_reconhecido',
            recebidoEm,
            indice,
          ].join('|'),
        ),
      };
    })
    .filter((evento): evento is EventoLogica => evento !== null);
}

/**
 * Id do job da entrega. Uma entrega = um job, mesmo com vários veículos em
 * `data`. Não contém `:` (restrição do BullMQ).
 */
export function idDoJobDaEntregaLogica(
  eventos: readonly EventoLogica[],
  recebidoEm: number,
): string {
  const identidade =
    eventos.length > 0
      ? eventos.map((e) => e.hash).join('|')
      : `logica|sem-evento|${recebidoEm}`;
  return `logica-${sha256(identidade)}`;
}

/** Valor da coluna `evento` para o tipo. */
export function eventoCanonicoLogica(tipo: TipoDeEventoLogica | null): string {
  if (tipo === 'IGNICAO_LIGADA') return EVENTO_LOGICA_IGNICAO_LIGADA;
  if (tipo === 'IGNICAO_DESLIGADA') return EVENTO_LOGICA_IGNICAO_DESLIGADA;
  return EVENTO_LOGICA_NAO_RECONHECIDO;
}

/** Caminho de volta: tipo a partir da coluna `evento`. */
export function tipoDoEventoCanonico(
  evento: string | null,
): TipoDeEventoLogica | null {
  if (evento === EVENTO_LOGICA_IGNICAO_LIGADA) return 'IGNICAO_LIGADA';
  if (evento === EVENTO_LOGICA_IGNICAO_DESLIGADA) return 'IGNICAO_DESLIGADA';
  return null;
}

/** Placa só com letras e números, em maiúsculas. */
export function normalizarPlaca(placa: string | null | undefined): string {
  return (placa ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * Formas em que a mesma placa pode estar gravada no cadastro local: sem
 * separador (`ABC1D23`) e com hífen depois das três letras (`ABC-1D23`).
 */
export function variantesDePlaca(placa: string | null | undefined): string[] {
  const normalizada = normalizarPlaca(placa);
  if (!normalizada) return [];
  if (normalizada.length !== 7) return [normalizada];
  return [normalizada, `${normalizada.slice(0, 3)}-${normalizada.slice(3)}`];
}

/**
 * Chassi gravado quando o veículo do evento não foi encontrado: a coluna é
 * obrigatória, e o evento fica guardado para diagnóstico.
 */
export function chassiSentinelaLogica(
  evento: Pick<EventoLogica, 'veiculoId' | 'placa'>,
): string {
  const placa = normalizarPlaca(evento.placa);
  return placa ? `PLACA:${placa}` : `VEICULO:${evento.veiculoId ?? '?'}`;
}

/** Último evento de ignição já tratado para o veículo. */
export interface UltimoEventoLogica {
  tipo: TipoDeEventoLogica;
  recebidoEm: number;
}

export type DecisaoDoEventoLogica =
  /** Segue para o push. */
  | 'notificar'
  /** Reenvio: mesmo tipo do último tratado, dentro da janela. */
  | 'duplicado'
  /** Chegou depois de um evento mais novo já tratado (a fila não tem ordem). */
  | 'atrasado';

export function decidirEventoLogica(
  evento: Pick<EventoLogica, 'tipo' | 'recebidoEm'>,
  ultimo: UltimoEventoLogica | null,
): DecisaoDoEventoLogica {
  if (!ultimo) return 'notificar';
  if (ultimo.recebidoEm > evento.recebidoEm) return 'atrasado';
  if (
    ultimo.tipo === evento.tipo &&
    evento.recebidoEm - ultimo.recebidoEm < JANELA_DE_REENVIO_MS
  ) {
    return 'duplicado';
  }
  return 'notificar';
}
