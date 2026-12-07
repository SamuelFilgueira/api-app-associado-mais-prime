import { DomainError } from 'src/shared/erros/erros';

/**
 * Regra pura da indicação de novos clientes: código de indicação,
 * normalização e validação dos dados do indicado, link de indicação e
 * interpretação da busca do painel. Sem Nest, sem Prisma, sem relógio; a
 * aleatoriedade do código entra por parâmetro.
 */

/** Por onde a indicação chegou. */
export const ORIGENS_DA_INDICACAO = ['APP', 'LINK'] as const;
export type OrigemDaIndicacao = (typeof ORIGENS_DA_INDICACAO)[number];

export function ehOrigemDaIndicacao(
  valor: unknown,
): valor is OrigemDaIndicacao {
  return ORIGENS_DA_INDICACAO.includes(valor as OrigemDaIndicacao);
}

function texto(valor: unknown): string {
  return typeof valor === 'string' || typeof valor === 'number'
    ? String(valor).trim()
    : '';
}

// ── Código de indicação ────────────────────────────────────────────────

/**
 * Letras e números do código, sem os que se confundem ao ler ou ditar
 * (0/O, 1/I/L). 31 símbolos.
 */
export const ALFABETO_DO_CODIGO = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

/** 31^8 ≈ 850 bilhões de combinações: não dá para adivinhar nem enumerar. */
export const TAMANHO_DO_CODIGO = 8;

const CODIGO_VALIDO = new RegExp(
  `^[${ALFABETO_DO_CODIGO}]{${TAMANHO_DO_CODIGO}}$`,
);

/**
 * Gera um código de indicação. `sortear(limite)` devolve um inteiro em
 * `[0, limite)` e deve vir de fonte criptográfica (`crypto.randomInt`): o
 * código é o que protege o link, então não pode ser previsível.
 */
export function gerarCodigoDeIndicacao(
  sortear: (limite: number) => number,
): string {
  let codigo = '';
  for (let i = 0; i < TAMANHO_DO_CODIGO; i++) {
    codigo += ALFABETO_DO_CODIGO[sortear(ALFABETO_DO_CODIGO.length)];
  }
  return codigo;
}

/**
 * Código como chega do link ou digitado: aceita minúsculas, espaços e
 * hífens. Qualquer coisa fora do formato → `null` (não existe).
 */
export function normalizarCodigoDeIndicacao(valor: unknown): string | null {
  const codigo = texto(valor).toUpperCase().replace(/[\s-]/g, '');
  return CODIGO_VALIDO.test(codigo) ? codigo : null;
}

// ── Dados do indicado ──────────────────────────────────────────────────

/** Campos do formulário, como chegam do app ou da página do link. */
export interface DadosInformados {
  nome?: unknown;
  telefone?: unknown;
  placa?: unknown;
  email?: unknown;
}

/** Dados do indicado prontos para gravar. Os quatro são obrigatórios. */
export interface DadosDoIndicado {
  nome: string;
  /** Só dígitos, com DDD: 10 (fixo) ou 11 (celular). */
  telefone: string;
  /** Sem hífen, em maiúsculas. */
  placa: string;
  email: string;
}

export type CampoDaIndicacao = keyof DadosDoIndicado;

export const TAMANHO_MAXIMO = { nome: 150, email: 150 } as const;

function campoInvalido(campo: CampoDaIndicacao, mensagem: string): DomainError {
  return new DomainError(
    `INDICACAO_${campo.toUpperCase()}_INVALIDO`,
    mensagem,
    {
      status: 422,
      detalhes: { campo },
    },
  );
}

/** Nome sem espaços repetidos; exige ao menos 3 caracteres e uma letra. */
export function normalizarNome(valor: unknown): string {
  const nome = texto(valor).replace(/\s+/g, ' ');
  if (nome.length < 3 || !/\p{L}/u.test(nome)) {
    throw campoInvalido(
      'nome',
      'Informe o nome completo de quem será indicado.',
    );
  }
  if (nome.length > TAMANHO_MAXIMO.nome) {
    throw campoInvalido(
      'nome',
      `O nome pode ter no máximo ${TAMANHO_MAXIMO.nome} caracteres.`,
    );
  }
  return nome;
}

/**
 * Telefone brasileiro com DDD, só dígitos. Aceita máscara e o prefixo do
 * país (`+55`). Celular tem 11 dígitos e o terceiro é 9; fixo tem 10.
 */
export function normalizarTelefone(valor: unknown): string {
  let digitos = texto(valor).replace(/\D/g, '');
  if (digitos.length > 11 && digitos.startsWith('55')) {
    digitos = digitos.slice(2);
  }
  const valido =
    /^[1-9]\d{9,10}$/.test(digitos) &&
    (digitos.length === 10 || digitos[2] === '9');
  if (!valido) {
    throw campoInvalido(
      'telefone',
      'Informe um telefone válido, com DDD. Ex.: (21) 99999-0000.',
    );
  }
  return digitos;
}

/**
 * Placa no padrão antigo (AAA9999) ou Mercosul (AAA9A99), sem hífen e em
 * maiúsculas.
 */
export function normalizarPlaca(valor: unknown): string {
  const placa = texto(valor)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  if (!/^[A-Z]{3}\d[A-Z0-9]\d{2}$/.test(placa)) {
    throw campoInvalido(
      'placa',
      'Informe a placa do veículo. Ex.: ABC1D23 ou ABC-1234.',
    );
  }
  return placa;
}

/** E-mail em minúsculas. */
export function normalizarEmail(valor: unknown): string {
  const email = texto(valor).toLowerCase();
  if (
    email.length > TAMANHO_MAXIMO.email ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)
  ) {
    throw campoInvalido('email', 'Informe um e-mail válido.');
  }
  return email;
}

/**
 * Valida e normaliza os dados do indicado — nome, telefone, placa e e-mail,
 * todos obrigatórios. A mesma regra vale para o app e para a página do
 * link. Lança `DomainError` 422 com `code` `INDICACAO_<CAMPO>_INVALIDO` e o
 * `campo` no corpo.
 */
export function normalizarIndicado(dados: DadosInformados): DadosDoIndicado {
  return {
    nome: normalizarNome(dados.nome),
    telefone: normalizarTelefone(dados.telefone),
    placa: normalizarPlaca(dados.placa),
    email: normalizarEmail(dados.email),
  };
}

/** Primeiro nome com inicial maiúscula — o que a página pública mostra. */
export function primeiroNome(nomeCompleto: unknown): string {
  const primeiro = texto(nomeCompleto).split(/\s+/)[0] ?? '';
  if (!primeiro) return '';
  return (
    primeiro.charAt(0).toLocaleUpperCase('pt-BR') +
    primeiro.slice(1).toLocaleLowerCase('pt-BR')
  );
}

/**
 * Link de indicação: a URL da página pública com o código do associado em
 * `codigo`. `null` quando a página não está configurada ou a URL é inválida.
 */
export function montarLinkDeIndicacao(
  urlDaPagina: string | null | undefined,
  codigo: string,
): string | null {
  const base = urlDaPagina?.trim();
  if (!base || !CODIGO_VALIDO.test(codigo)) return null;
  try {
    const url = new URL(base);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    url.searchParams.set('codigo', codigo);
    return url.toString();
  } catch {
    return null;
  }
}

// ── Busca do painel ────────────────────────────────────────────────────

/**
 * Filtro "código de indicação" do painel: aceita o código inteiro ou só o
 * começo, para filtrar enquanto o operador digita. Vazio → `null`.
 */
export function lerFiltroDeCodigo(valor: unknown): string | null {
  const trecho = texto(valor)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, TAMANHO_DO_CODIGO);
  return trecho || null;
}

/** O que o painel pode procurar a partir do texto digitado. */
export interface BuscaInterpretada {
  /** Trecho do nome do indicado ou de quem indicou. */
  texto: string;
  /** Trecho de placa (sem hífen, maiúsculas), quando o texto parece placa. */
  placa: string | null;
  /** Trecho de telefone (4+ dígitos), quando o texto é numérico. */
  telefone: string | null;
  /** CPF de quem indicou, quando o texto tem exatamente 11 dígitos. */
  cpf: string | null;
  /** Código de indicação, quando o texto é um código completo. */
  codigo: string | null;
}

const TAMANHO_MAXIMO_DA_BUSCA = 100;

/**
 * Interpreta a busca livre do painel: o mesmo campo procura por nome (do
 * indicado ou de quem indicou), placa, telefone, CPF ou código de quem
 * indicou. Texto vazio → `null` (sem filtro).
 */
export function interpretarBusca(valor: unknown): BuscaInterpretada | null {
  const bruto = texto(valor)
    .replace(/\s+/g, ' ')
    .slice(0, TAMANHO_MAXIMO_DA_BUSCA);
  if (!bruto) return null;

  const alfanumerico = bruto.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const digitos = bruto.replace(/\D/g, '');
  // Só dígitos, espaços e pontuação de máscara: é telefone/CPF, não nome.
  const soNumeros = /^[\d\s().+-]+$/.test(bruto);

  return {
    texto: bruto,
    placa:
      alfanumerico.length >= 3 &&
      alfanumerico.length <= 7 &&
      /[A-Z]/.test(alfanumerico)
        ? alfanumerico
        : null,
    telefone: soNumeros && digitos.length >= 4 ? digitos.slice(-11) : null,
    cpf: soNumeros && digitos.length === 11 ? digitos : null,
    codigo: normalizarCodigoDeIndicacao(bruto),
  };
}

export interface Paginacao {
  pagina: number;
  porPagina: number;
  pular: number;
}

const POR_PAGINA_PADRAO = 20;
const POR_PAGINA_MAXIMO = 100;

/** Paginação tolerante: valor ausente ou inválido cai no padrão. */
export function paginar(pagina?: unknown, porPagina?: unknown): Paginacao {
  const p = Math.trunc(Number(pagina));
  const t = Math.trunc(Number(porPagina));
  const paginaOk = Number.isFinite(p) && p >= 1 ? p : 1;
  const porPaginaOk =
    Number.isFinite(t) && t >= 1
      ? Math.min(t, POR_PAGINA_MAXIMO)
      : POR_PAGINA_PADRAO;
  return {
    pagina: paginaOk,
    porPagina: porPaginaOk,
    pular: (paginaOk - 1) * porPaginaOk,
  };
}
