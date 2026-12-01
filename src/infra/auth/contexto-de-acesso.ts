/**
 * IP e User-Agent de uma requisição HTTP, para auditoria de acesso.
 *
 * O IP é o `req.ip` do Express: com `trust proxy` configurado no `main.ts`
 * ele já é o do cliente (o `X-Forwarded-For` cru pode ser forjado por quem
 * chama, por isso não é lido aqui).
 */
export interface RequisicaoComOrigem {
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
}

export interface OrigemDaRequisicao {
  ip: string | null;
  userAgent: string | null;
}

export function origemDaRequisicao(
  req: RequisicaoComOrigem | null | undefined,
): OrigemDaRequisicao {
  const ip = req?.ip ?? req?.socket?.remoteAddress ?? null;
  const ua = req?.headers?.['user-agent'];
  return {
    ip: ip ? ip.replace(/^::ffff:/, '') : null,
    userAgent: typeof ua === 'string' && ua.trim() ? ua : null,
  };
}
