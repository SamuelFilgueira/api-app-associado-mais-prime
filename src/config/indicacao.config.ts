/**
 * Indicação de novos clientes (módulo `src/indicacao`).
 *
 * `INDICACAO_PAGINA_URL` é o endereço público da página de indicação
 * (repositório PaginaIndicacaoApp) deste deploy. O link que o associado
 * compartilha é essa URL com `?codigo=<código de indicação do associado>`
 * (o código é aleatório; o id da conta não vai no link).
 *
 * Opcional: sem ela (ou com valor que não é http/https) a API continua
 * recebendo indicações pelo app, e `GET /api/indicacao/meu-link` devolve
 * `link: null` — o app esconde o compartilhamento.
 */
export function paginaDeIndicacaoUrl(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const valor = env.INDICACAO_PAGINA_URL?.trim();
  if (!valor) return null;
  try {
    const url = new URL(valor);
    return url.protocol === 'https:' || url.protocol === 'http:'
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}
