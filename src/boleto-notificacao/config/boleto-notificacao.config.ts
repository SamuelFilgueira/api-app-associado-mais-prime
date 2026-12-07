import { Injectable, Logger } from '@nestjs/common';
import { TENANT } from 'src/config/tenant.config';
import { SGA_BASE_URL } from 'src/integrations/hinova/hinova.constants';
import {
  DIA_MAXIMO_DA_REGUA,
  DIA_MINIMO_DA_REGUA,
  etapasDaRegua,
  TIPOS_MENSAGEM,
  TipoMensagem,
} from 'src/boleto-notificacao/domain/regua-tipos';

// As etapas da régua são regra de domínio; reexportadas aqui porque é deste
// arquivo que o módulo sempre as importou.
export { TIPOS_MENSAGEM };
export type { TipoMensagem };

export interface MensagemConfig {
  titulo: string;
  corpo: string;
}

export interface BoletoNotificacaoConfig {
  /** Rotina agendada ligada (BOLETO_NOTIFICACAO_ENABLED). Execução manual funciona mesmo desligada. */
  enabled: boolean;
  /** Horário do disparo diário (HH:mm, fuso America/Sao_Paulo). Régua: 11:00. */
  horario: string;
  /** Cron derivado do horário. */
  cronPattern: string;
  /**
   * Etapas que a rotina executa, na ordem. Régua padrão: DM5, D0, D1, D5, D6
   * e D20. Régua por dias: uma etapa por dia de `dias` (DM10, DM5, D0, D5…).
   */
  etapas: TipoMensagem[];
  /**
   * Régua por dias (BOLETO_NOTIFICACAO_REGUA_DIAS): dias em relação ao
   * vencimento, em ordem crescente — negativo = antes, 0 = no dia, positivo =
   * depois. Cada dia é uma etapa de dia exato. Ausente = régua padrão.
   */
  dias?: number[];
  /**
   * Régua por dias: variáveis da régua padrão que estão definidas no ambiente
   * e NÃO são usadas (offsets, alcance do D+20 e contrato suspenso).
   */
  variaveisIgnoradas?: string[];
  /**
   * Offsets em dias corridos a partir de D (vencimento efetivo).
   * DM5 é a etapa pré-vencimento: valor N = janela de D-N até D-1.
   * Na régua por dias: a distância de cada etapa ao vencimento.
   */
  offsets: Record<TipoMensagem, number>;
  /** Textos por etapa (tokens: {nome}, {placa}, {mes}, {data}, {vencimento}, {quantidade}). */
  mensagens: Record<TipoMensagem, MensagemConfig>;
  /**
   * Códigos de tipo de boleto considerados na régua (ex.: 1=MENSALIDADE,
   * 5=FECHAMENTO). Vazio = todos os boletos ABERTOS do vencimento.
   */
  codigosTipoBoleto: string[];
  /**
   * Situações de veículo que caracterizam "contrato suspenso" (exigido pela
   * régua nas etapas D+6 e D+20). Vazio = não aplica o filtro extra. Sempre
   * vazio na régua por dias: nela toda etapa vale para qualquer boleto aberto.
   */
  situacoesContratoSuspenso: string[];
  /**
   * Dias de atraso ALÉM do D+20 que ainda recebem a mensagem D+20 no
   * catch-up (boleto que entra atrasado na régua). Default 40 → cobre até
   * D+60; evita notificar dívidas muito antigas na virada da rotina.
   */
  alcanceD20: number;
  /** Registros por página na consulta SGA. */
  quantidadePorPagina: number;
  /**
   * Pausa entre páginas consecutivas da consulta ao SGA (ms). A Hinova bloqueia
   * temporariamente o token por "extração de dados" quando as páginas chegam
   * em rajada; espaçar as páginas descaracteriza o padrão. Default 60 000 ms
   * (1 página por minuto). 0 desliga. Não há pausa antes da primeira página.
   */
  pausaEntrePaginasMs: number;
  /** Minutos de espera antes de consultar os receipts do Expo. */
  receiptsDelayMinutos: number;
  /** Tenants processados (default: TENANT.baseNames). */
  tenants: string[];
  /** Base URL da API SGA. */
  sgaBaseUrl: string;
  /** Arquivo JSON usado no lugar do SGA (somente dev/homologação). */
  sgaMockFile?: string;
}

/** Textos oficiais da régua (PDF do gestor, versão 10/09/2026). */
const DEFAULT_MENSAGENS: Record<TipoMensagem, MensagemConfig> = {
  DM5: {
    titulo: 'Seu boleto de {mes} já está no app',
    corpo:
      'Oi, {nome}! O boleto da sua proteção já está disponível e vence em {data}. Quando quiser, é só abrir o app e pagar.',
  },
  D0: {
    titulo: 'Seu boleto vence hoje',
    corpo:
      '{nome}, o boleto da proteção do {placa} vence hoje. Pague em poucos toques pelo app e siga tranquilo.',
  },
  D1: {
    titulo: 'Lembrete rápido sobre seu boleto',
    corpo:
      'Oi, {nome}. Notamos que o boleto de {mes} ainda está em aberto. Sem problema — dá pra resolver direto pelo app agora mesmo.',
  },
  D5: {
    titulo: 'Hoje é o último dia para manter sua proteção',
    corpo:
      '{nome}, hoje é o último dia para pagar o boleto de {mes}. A partir de amanhã o {placa} fica sem a proteção da MAIS PRIME. Regularize pelo app.',
  },
  D6: {
    titulo: 'Seu veículo está sem proteção',
    corpo:
      '{nome}, o boleto de {mes} não foi pago e o {placa} está sem a proteção da MAIS PRIME. Regularize agora pelo app e fique protegido de novo.',
  },
  D20: {
    titulo: 'Último dia para reativar sem nova vistoria',
    corpo:
      '{nome}, hoje é o último dia para pagar e reativar sua proteção sem nova vistoria. Depois de hoje, o {placa} precisará ser vistoriado de novo. Resolva pelo app.',
  },
};

/** Offsets padrão da régua (DM5 = janela D-5..D-1). */
const DEFAULT_OFFSETS: Record<TipoMensagem, number> = {
  DM5: 5,
  D0: 0,
  D1: 1,
  D5: 5,
  D6: 6,
  D20: 20,
};

export const SGA_BASE_URL_PADRAO = SGA_BASE_URL;

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === '') return fallback;
  return ['1', 'true', 'yes', 'sim', 'on'].includes(value.trim().toLowerCase());
}

function parseInteiro(
  nome: string,
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(
      `${nome}="${value}" inválido: esperado inteiro entre ${min} e ${max}`,
    );
  }
  return parsed;
}

function parseLista(value: string | undefined): string[] {
  if (value === undefined || value.trim() === '') return [];
  return Array.from(
    new Set(
      value
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean),
    ),
  );
}

function parseHorario(value: string | undefined): {
  horario: string;
  cron: string;
} {
  const raw = (value ?? '11:00').trim();
  const match = raw.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) {
    throw new Error(`BOLETO_NOTIFICACAO_HORARIO="${raw}" inválido: use HH:mm`);
  }
  const hora = Number(match[1]);
  const minuto = Number(match[2]);
  if (hora > 23 || minuto > 59) {
    throw new Error(`BOLETO_NOTIFICACAO_HORARIO="${raw}" inválido: use HH:mm`);
  }
  return {
    horario: `${String(hora).padStart(2, '0')}:${String(minuto).padStart(2, '0')}`,
    cron: `${minuto} ${hora} * * *`,
  };
}

function parseTenants(value: string | undefined): string[] {
  const todos = TENANT.baseNames;
  if (value === undefined || value.trim() === '') return todos;
  const lista = value
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
  const desconhecidos = lista.filter((t) => !todos.includes(t));
  if (desconhecidos.length) {
    throw new Error(
      `BOLETO_NOTIFICACAO_TENANTS contém bases desconhecidas: ${desconhecidos.join(', ')} (configuradas: ${todos.join(', ')})`,
    );
  }
  return lista;
}

function parseMensagens(
  env: NodeJS.ProcessEnv,
): Record<TipoMensagem, MensagemConfig> {
  const mensagens = {} as Record<TipoMensagem, MensagemConfig>;
  for (const tipo of TIPOS_MENSAGEM) {
    mensagens[tipo] = {
      titulo:
        env[`BOLETO_NOTIFICACAO_MSG_${tipo}_TITULO`]?.trim() ||
        DEFAULT_MENSAGENS[tipo].titulo,
      corpo:
        env[`BOLETO_NOTIFICACAO_MSG_${tipo}_CORPO`]?.trim() ||
        DEFAULT_MENSAGENS[tipo].corpo,
    };
  }
  return mensagens;
}

function parseOffsets(env: NodeJS.ProcessEnv): Record<TipoMensagem, number> {
  const offsets = {} as Record<TipoMensagem, number>;
  for (const tipo of TIPOS_MENSAGEM) {
    // D0 é sempre o próprio vencimento
    offsets[tipo] =
      tipo === 'D0'
        ? 0
        : parseInteiro(
            `BOLETO_NOTIFICACAO_OFFSET_${tipo}`,
            env[`BOLETO_NOTIFICACAO_OFFSET_${tipo}`],
            DEFAULT_OFFSETS[tipo],
            1,
            60,
          );
  }
  return offsets;
}

/** Variáveis que só existem para a régua padrão. */
const VARIAVEIS_SO_DA_REGUA_PADRAO = [
  'BOLETO_NOTIFICACAO_OFFSET_DM5',
  'BOLETO_NOTIFICACAO_OFFSET_D1',
  'BOLETO_NOTIFICACAO_OFFSET_D5',
  'BOLETO_NOTIFICACAO_OFFSET_D6',
  'BOLETO_NOTIFICACAO_OFFSET_D20',
  'BOLETO_NOTIFICACAO_D20_ALCANCE',
  'BOLETO_NOTIFICACAO_SITUACOES_SUSPENSO',
];

/**
 * BOLETO_NOTIFICACAO_REGUA_DIAS: lista de dias em relação ao vencimento
 * (ex.: `-10,-5,-3,0,5`). Vazio = régua padrão (`undefined`). Devolve os dias
 * em ordem crescente; valor fora do formato ou repetido derruba o boot.
 */
function parseDiasDaRegua(value: string | undefined): number[] | undefined {
  if (value === undefined || value.trim() === '') return undefined;
  const dias = value.split(',').map((bruto) => {
    const texto = bruto.trim();
    const dia = /^[+-]?\d+$/.test(texto) ? Number(texto) + 0 : NaN;
    if (
      !Number.isInteger(dia) ||
      dia < DIA_MINIMO_DA_REGUA ||
      dia > DIA_MAXIMO_DA_REGUA
    ) {
      throw new Error(
        `BOLETO_NOTIFICACAO_REGUA_DIAS="${value}" inválido: "${texto}" não é um dia — use inteiros entre ${DIA_MINIMO_DA_REGUA} e ${DIA_MAXIMO_DA_REGUA} separados por vírgula (negativo = antes do vencimento, 0 = no dia, positivo = depois)`,
      );
    }
    return dia;
  });
  const repetido = dias.find((dia, i) => dias.indexOf(dia) !== i);
  if (repetido !== undefined) {
    throw new Error(
      `BOLETO_NOTIFICACAO_REGUA_DIAS="${value}" inválido: o dia ${repetido} aparece mais de uma vez`,
    );
  }
  return dias.sort((a, b) => a - b);
}

/**
 * Textos da régua por dias. Não há texto padrão: os da régua padrão citam a
 * regra e a marca de quem a definiu, e sair com eles por esquecimento seria
 * mandar a mensagem errada. Etapa sem título ou corpo derruba o boot.
 */
function parseMensagensDaReguaPorDias(
  env: NodeJS.ProcessEnv,
  etapas: TipoMensagem[],
): Record<TipoMensagem, MensagemConfig> {
  const mensagens: Record<TipoMensagem, MensagemConfig> = {};
  const faltando: string[] = [];
  for (const tipo of etapas) {
    const titulo = env[`BOLETO_NOTIFICACAO_MSG_${tipo}_TITULO`]?.trim() ?? '';
    const corpo = env[`BOLETO_NOTIFICACAO_MSG_${tipo}_CORPO`]?.trim() ?? '';
    if (!titulo) faltando.push(`BOLETO_NOTIFICACAO_MSG_${tipo}_TITULO`);
    if (!corpo) faltando.push(`BOLETO_NOTIFICACAO_MSG_${tipo}_CORPO`);
    mensagens[tipo] = { titulo, corpo };
  }
  if (faltando.length > 0) {
    throw new Error(
      `BOLETO_NOTIFICACAO_REGUA_DIAS: toda etapa da régua por dias precisa de título e corpo — defina ${faltando.join(', ')}`,
    );
  }
  return mensagens;
}

/**
 * O que muda entre a régua padrão e a régua por dias. Na padrão, tudo sai
 * das mesmas variáveis e defaults de sempre.
 */
function parseRegua(
  env: NodeJS.ProcessEnv,
): Pick<
  BoletoNotificacaoConfig,
  | 'etapas'
  | 'dias'
  | 'variaveisIgnoradas'
  | 'offsets'
  | 'mensagens'
  | 'situacoesContratoSuspenso'
  | 'alcanceD20'
> {
  const dias = parseDiasDaRegua(env.BOLETO_NOTIFICACAO_REGUA_DIAS);
  if (!dias) {
    return {
      etapas: TIPOS_MENSAGEM,
      offsets: parseOffsets(env),
      mensagens: parseMensagens(env),
      situacoesContratoSuspenso: parseLista(
        env.BOLETO_NOTIFICACAO_SITUACOES_SUSPENSO,
      ),
      alcanceD20: parseInteiro(
        'BOLETO_NOTIFICACAO_D20_ALCANCE',
        env.BOLETO_NOTIFICACAO_D20_ALCANCE,
        40,
        0,
        365,
      ),
    };
  }

  const etapas = etapasDaRegua({ dias });
  return {
    etapas,
    dias,
    variaveisIgnoradas: VARIAVEIS_SO_DA_REGUA_PADRAO.filter(
      (nome) => (env[nome] ?? '').trim() !== '',
    ),
    offsets: Object.fromEntries(
      etapas.map((tipo, i) => [tipo, Math.abs(dias[i])]),
    ),
    mensagens: parseMensagensDaReguaPorDias(env, etapas),
    // Faixa de atraso e contrato suspenso são regras da régua padrão.
    situacoesContratoSuspenso: [],
    alcanceD20: 0,
  };
}

/**
 * Carrega a configuração da rotina a partir das variáveis de ambiente,
 * aplicando defaults e validando valores. Lança erro em configuração inválida.
 */
export function loadBoletoNotificacaoConfig(
  env: NodeJS.ProcessEnv = process.env,
): BoletoNotificacaoConfig {
  const { horario, cron } = parseHorario(env.BOLETO_NOTIFICACAO_HORARIO);

  return {
    enabled: parseBoolean(env.BOLETO_NOTIFICACAO_ENABLED, false),
    horario,
    cronPattern: cron,
    ...parseRegua(env),
    codigosTipoBoleto: parseLista(env.BOLETO_NOTIFICACAO_CODIGOS_TIPO_BOLETO),
    quantidadePorPagina: parseInteiro(
      'BOLETO_NOTIFICACAO_QTD_POR_PAGINA',
      env.BOLETO_NOTIFICACAO_QTD_POR_PAGINA,
      500,
      1,
      5000,
    ),
    pausaEntrePaginasMs: parseInteiro(
      'BOLETO_NOTIFICACAO_PAUSA_ENTRE_PAGINAS_MS',
      env.BOLETO_NOTIFICACAO_PAUSA_ENTRE_PAGINAS_MS,
      60_000,
      0,
      300_000,
    ),
    receiptsDelayMinutos: parseInteiro(
      'BOLETO_NOTIFICACAO_RECEIPTS_DELAY_MIN',
      env.BOLETO_NOTIFICACAO_RECEIPTS_DELAY_MIN,
      15,
      1,
      1440,
    ),
    tenants: parseTenants(env.BOLETO_NOTIFICACAO_TENANTS),
    sgaBaseUrl: (env.SGA_API_BASE_URL?.trim() || SGA_BASE_URL_PADRAO).replace(
      /\/+$/,
      '',
    ),
    sgaMockFile: env.BOLETO_NOTIFICACAO_SGA_MOCK_FILE?.trim() || undefined,
  };
}

/**
 * Provider que expõe a configuração carregada uma única vez no boot.
 */
@Injectable()
export class BoletoNotificacaoConfigService {
  private readonly logger = new Logger(BoletoNotificacaoConfigService.name);
  private readonly config: BoletoNotificacaoConfig;

  constructor() {
    this.config = loadBoletoNotificacaoConfig();
    const regua = this.config.dias
      ? `regua=POR_DIAS dias=[${this.config.dias.join(',')}] etapas=[${this.config.etapas.join(',')}] `
      : `offsets=DM5:${this.config.offsets.DM5}/D1:${this.config.offsets.D1}/D5:${this.config.offsets.D5}/D6:${this.config.offsets.D6}/D20:${this.config.offsets.D20} `;
    this.logger.log(
      `[BOLETO-NOTIF] Config: enabled=${this.config.enabled} horario=${this.config.horario} ` +
        regua +
        `tiposBoleto=[${this.config.codigosTipoBoleto.join(',') || 'todos'}] ` +
        `suspenso=[${this.config.situacoesContratoSuspenso.join(',') || 'sem filtro'}] ` +
        `pagina=${this.config.quantidadePorPagina} pausaEntrePaginas=${this.config.pausaEntrePaginasMs}ms tenants=[${this.config.tenants.join(',')}]` +
        `${this.config.sgaMockFile ? ' MOCK_SGA=' + this.config.sgaMockFile : ''}`,
    );
    if (this.config.variaveisIgnoradas?.length) {
      this.logger.warn(
        `[BOLETO-NOTIF] régua por dias (BOLETO_NOTIFICACAO_REGUA_DIAS) ativa: ${this.config.variaveisIgnoradas.join(', ')} ${this.config.variaveisIgnoradas.length > 1 ? 'estão definidas e não são usadas' : 'está definida e não é usada'}`,
      );
    }
  }

  get(): BoletoNotificacaoConfig {
    return this.config;
  }
}
