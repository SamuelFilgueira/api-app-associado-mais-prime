/**
 * Regras da busca de postos (funções puras): paginação local sobre a lista
 * do Clubgas e a chave do cache dessa lista.
 */

/** Postos por página na resposta ao app. */
export const POSTOS_POR_PAGINA = 5;

/**
 * Por quanto tempo a lista de postos de uma busca é reaproveitada. O Clubgas
 * devolve a lista INTEIRA a cada chamada e o app pagina de 5 em 5: sem cache,
 * rolar a lista repetia a mesma consulta a cada página.
 */
export const TTL_DO_CACHE_DE_POSTOS_SEG = 15 * 60;

/**
 * Casas decimais das coordenadas na chave do cache: 3 casas ≈ 110 m. Leituras
 * de GPS do mesmo lugar (que variam alguns metros entre uma página e outra)
 * caem na mesma chave; quem se desloca de verdade faz uma busca nova.
 */
const CASAS_DA_COORDENADA = 3;

function coordenadaNormalizada(valor: number): string {
  const fator = 10 ** CASAS_DA_COORDENADA;
  // `+ 0` desfaz o zero negativo de `Math.round(-0.0001 * fator)`.
  return (Math.round(valor * fator) / fator + 0).toFixed(CASAS_DA_COORDENADA);
}

/** Placa sem máscara nem caixa: `abc-1d23` e `ABC1D23` são a mesma busca. */
function placaNormalizada(placa: string): string {
  return placa.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * Chave do cache da lista de postos, SEM a base (o `CacheService` a prefixa).
 *
 * A placa faz parte da chave porque é parâmetro da consulta ao Clubgas: é
 * ela que o Clubgas valida, e nada garante que a lista seja a mesma para
 * veículos diferentes.
 */
export function chaveDoCacheDePostos(busca: {
  latitude: number;
  longitude: number;
  placa: string;
}): string {
  return [
    'postos',
    placaNormalizada(busca.placa),
    coordenadaNormalizada(busca.latitude),
    coordenadaNormalizada(busca.longitude),
  ].join(':');
}

export interface PaginaDePostos<T> {
  pagination: {
    totalElements: number;
    pageSize: number;
    pageNumber: number;
    totalPages: number;
  };
  result: T[];
  /** Índices (base 0) do recorte desta página na lista completa. */
  inicio: number;
  fim: number;
}

/** Recorta a página pedida da lista completa devolvida pelo Clubgas. */
export function paginarPostos<T>(
  postos: readonly T[],
  pagina: number,
  porPagina: number = POSTOS_POR_PAGINA,
): PaginaDePostos<T> {
  const totalElements = postos.length;
  const inicio = (pagina - 1) * porPagina;
  const fim = inicio + porPagina;

  return {
    pagination: {
      totalElements,
      pageSize: porPagina,
      pageNumber: pagina,
      totalPages: Math.ceil(totalElements / porPagina),
    },
    result: postos.slice(inicio, fim),
    inicio,
    fim,
  };
}

/** Ordenações que o app oferece na tela de postos. */
export type OrdenacaoDePostos = 'distancia' | 'preco' | 'economia';

export interface FiltrosDePostos {
  /** Título do combustível (`precoCombustivel[].titulo`); vazio = todos. */
  tipoCombustivel?: string | null;
  /** Ausente ou desconhecida = `distancia`. */
  ordenacao?: string | null;
}

interface PrecoDoCombustivel {
  titulo?: unknown;
  precoClubGas?: unknown;
  precoBomba?: unknown;
}

function textoComparavel(valor: unknown): string {
  return typeof valor === 'string' ? valor.trim().toUpperCase() : '';
}

/** Preço do Clubgas vem como texto (`"5.79"` ou `"5,79"`). */
function numero(valor: unknown): number {
  if (typeof valor === 'number') return valor;
  if (typeof valor !== 'string') return NaN;
  return Number.parseFloat(valor.replace(',', '.'));
}

function combustiveisDoPosto(posto: unknown): PrecoDoCombustivel[] {
  const lista = (posto as { precoCombustivel?: unknown } | null)
    ?.precoCombustivel;
  return Array.isArray(lista) ? (lista as PrecoDoCombustivel[]) : [];
}

/** Combustíveis do posto que entram na comparação (todos, ou só o filtrado). */
function combustiveisConsiderados(
  posto: unknown,
  tipo: string,
): PrecoDoCombustivel[] {
  const todos = combustiveisDoPosto(posto);
  return tipo ? todos.filter((c) => textoComparavel(c.titulo) === tipo) : todos;
}

/** Menor preço Clubgas entre os combustíveis considerados (sem preço = fim). */
function menorPreco(posto: unknown, tipo: string): number {
  const precos = combustiveisConsiderados(posto, tipo)
    .map((c) => numero(c.precoClubGas))
    .filter((p) => Number.isFinite(p));
  return precos.length ? Math.min(...precos) : Number.POSITIVE_INFINITY;
}

/** Maior economia (bomba − Clubgas) entre os combustíveis considerados. */
function maiorEconomia(posto: unknown, tipo: string): number {
  const economias = combustiveisConsiderados(posto, tipo)
    .map((c) => numero(c.precoBomba) - numero(c.precoClubGas))
    .filter((e) => Number.isFinite(e));
  return economias.length ? Math.max(...economias) : Number.NEGATIVE_INFINITY;
}

/**
 * Aplica o filtro de combustível e a ordenação pedidos pelo app, ANTES da
 * paginação (a lista do Clubgas vem inteira).
 *
 *  - sem `tipoCombustivel`: todos os postos; com ele, só os que vendem esse
 *    combustível (comparação sem diferenciar maiúsculas);
 *  - `distancia` (padrão, e qualquer valor desconhecido): a ordem do Clubgas,
 *    intocada — é o comportamento de sempre;
 *  - `preco`: menor preço Clubgas primeiro; `economia`: maior diferença entre
 *    bomba e Clubgas primeiro. Com combustível filtrado vale o preço dele;
 *    sem filtro, o melhor valor entre os combustíveis do posto. Posto sem
 *    preço legível vai para o fim; empate mantém a ordem do Clubgas.
 *
 * Não altera a lista recebida (ela pode ser a do cache).
 */
export function filtrarEOrdenarPostos<T>(
  postos: readonly T[],
  filtros: FiltrosDePostos = {},
): T[] {
  const tipo = textoComparavel(filtros.tipoCombustivel);
  const filtrados = tipo
    ? postos.filter((posto) => combustiveisConsiderados(posto, tipo).length > 0)
    : [...postos];

  if (filtros.ordenacao === 'preco') {
    return ordenarEstavel(filtrados, (posto) => menorPreco(posto, tipo));
  }
  if (filtros.ordenacao === 'economia') {
    return ordenarEstavel(filtrados, (posto) => -maiorEconomia(posto, tipo));
  }
  return filtrados;
}

/** Ordena pelo valor crescente; empates ficam na ordem original. */
function ordenarEstavel<T>(lista: T[], valorDe: (item: T) => number): T[] {
  return lista
    .map((item, indice) => ({ item, indice, valor: valorDe(item) }))
    .sort((a, b) => {
      if (a.valor === b.valor) return a.indice - b.indice;
      return a.valor < b.valor ? -1 : 1;
    })
    .map(({ item }) => item);
}

/**
 * Linha de log de um posto: posição na lista do Clubgas, página em que cai
 * na paginação local e os campos que identificam o posto. `>>` marca os
 * postos devolvidos nesta requisição.
 */
export function descreverPosto(
  posto: unknown,
  indice: number,
  porPagina: number,
  naPaginaAtual: boolean,
): string {
  const p = (posto ?? {}) as Record<string, string | number | undefined>;
  const marcador = naPaginaAtual ? '>>' : '  ';
  const pagina = Math.floor(indice / porPagina) + 1;
  return (
    `${marcador} #${indice + 1} pág.${pagina} | ${p.postoNome ?? '(sem nome)'} | ` +
    `${p.enderecoPosto ?? '(sem endereço)'} | ${p.distancia ?? '?'} km | ` +
    `lat=${p.latitude ?? '?'} lng=${p.longitude ?? '?'} | id=${p.id ?? '?'}`
  );
}
