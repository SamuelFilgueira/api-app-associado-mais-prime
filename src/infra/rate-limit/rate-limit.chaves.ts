import {
  FonteDeValor,
  NomeDaPolitica,
  POLITICAS_DE_LIMITE,
  PoliticaDeLimite,
} from 'src/infra/rate-limit/rate-limit.politicas';

/**
 * Formato das chaves do limite de requisições. Fica num lugar só porque quem
 * conta (o interceptor) e quem zera (ex.: o reset de senha pelo painel, que
 * libera o login do CPF) precisam chegar à MESMA chave.
 */

/** Rota anônima (login, recuperação de senha): não há base no token. */
export const SEM_BASE = '-';

export function chaveDeLimite(
  base: string,
  politica: NomeDaPolitica,
  indiceDaJanela: number,
  alvo: string,
): string {
  return `rl:${base}:${politica}:${indiceDaJanela}:${alvo}`;
}

/** Alvo das janelas `identificador` (CPF do corpo, e-mail do painel...). */
export function alvoDoIdentificador(identificador: string): string {
  return `id:${identificador}`;
}

/**
 * O identificador como entra na chave: só dígitos (CPF/CNPJ com ou sem
 * máscara viram a mesma chave) ou texto em minúsculas sem caracteres fora do
 * conjunto seguro. `null` quando não sobra nada.
 */
export function normalizarIdentificador(
  bruto: unknown,
  fonte: FonteDeValor,
): string | null {
  if (typeof bruto !== 'string' && typeof bruto !== 'number') return null;
  const texto = String(bruto).trim();
  const valor = fonte.digitos
    ? texto.replace(/\D/g, '')
    : texto.toLowerCase().replace(/[^a-z0-9@._-]/g, '');
  // Teto de tamanho: o valor vira parte de uma chave do Redis.
  return valor ? valor.slice(0, 80) : null;
}

/**
 * Chaves das janelas por `identificador` de uma política, como a rota
 * anônima as grava. É o que se apaga para liberar uma conta bloqueada por
 * tentativas (as janelas por IP não entram: não são da conta).
 */
export function chavesDoIdentificador(
  nome: NomeDaPolitica,
  bruto: unknown,
): string[] {
  const politica: PoliticaDeLimite = POLITICAS_DE_LIMITE[nome];
  if (!politica.identificador) return [];
  const identificador = normalizarIdentificador(bruto, politica.identificador);
  if (!identificador) return [];

  const chaves: string[] = [];
  politica.janelas.forEach((janela, indice) => {
    if (janela.chave !== 'identificador') return;
    chaves.push(
      chaveDeLimite(SEM_BASE, nome, indice, alvoDoIdentificador(identificador)),
    );
  });
  return chaves;
}
