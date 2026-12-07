/**
 * Etapas da régua de notificações.
 *
 * Régua PADRÃO (documento "Régua de notificações push — vencimento do boleto
 * mensal", versão 10/09/2026):
 *  DM5 = D-5 (boleto disponível) · D0 = vence hoje · D1 = D+1 (lembrete leve)
 *  D5 = D+5 (último dia com proteção) · D6 = D+6 (proteção suspensa)
 *  D20 = D+20 (último dia sem nova vistoria)
 *
 * Régua POR DIAS (`RegrasDeJanela.dias`): o deploy escolhe os dias em relação
 * ao vencimento e cada dia vira uma etapa de dia exato, nomeada por
 * `tipoDoDia` — `DM<n>` = n dias antes, `D0` = no dia, `D<n>` = n dias depois.
 */
export type TipoMensagem = string;

/** Etapas da régua padrão, na ordem em que são processadas. */
export const TIPOS_MENSAGEM: TipoMensagem[] = [
  'DM5',
  'D0',
  'D1',
  'D5',
  'D6',
  'D20',
];

/** Limites de um dia da régua por dias (os mesmos dos offsets da padrão). */
export const DIA_MINIMO_DA_REGUA = -60;
export const DIA_MAXIMO_DA_REGUA = 60;

/** Texto de uma etapa, com os tokens ainda por substituir. */
export interface ModeloDeMensagem {
  titulo: string;
  corpo: string;
}

/** O que a régua precisa da configuração para calcular as janelas. */
export interface RegrasDeJanela {
  /**
   * Régua padrão: offsets em dias corridos a partir de D (vencimento
   * efetivo). DM5 é a etapa pré-vencimento: valor N = janela de D-N até D-1.
   * Na régua por dias, a distância de cada etapa ao vencimento (só leitura).
   */
  offsets: Record<TipoMensagem, number>;
  /** Dias de atraso ALÉM do D+20 que ainda recebem a mensagem D+20. */
  alcanceD20: number;
  /**
   * Régua por dias: dias em relação ao vencimento (negativo = antes, 0 = no
   * dia, positivo = depois), sem repetição. Ausente = régua padrão.
   */
  dias?: number[];
}

/** Nome da etapa de um dia da régua por dias: -10 → DM10, 0 → D0, 5 → D5. */
export function tipoDoDia(dia: number): TipoMensagem {
  return dia < 0 ? `DM${-dia}` : `D${dia}`;
}

/** Etapas da régua configurada, na ordem em que são processadas. */
export function etapasDaRegua(
  regras: Pick<RegrasDeJanela, 'dias'>,
): TipoMensagem[] {
  return regras.dias ? regras.dias.map(tipoDoDia) : TIPOS_MENSAGEM;
}
