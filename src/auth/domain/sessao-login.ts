/**
 * Rastreabilidade de login do app: regra pura (sem Nest, Prisma nem HTTP).
 *
 * Cada login bem-sucedido do app abre uma SESSÃO, cujo id vai no JWT como
 * claim `sid`. A sessão guarda de onde o login veio (IP, User-Agent e o
 * dispositivo que o app informou) e deixa de valer quando é encerrada
 * (logout, encerramento pelo próprio associado ou pelo painel, ou novo login
 * no mesmo aparelho) ou quando o token vence.
 *
 * Token emitido antes desta funcionalidade não tem `sid`: continua valendo
 * como sempre e só não aparece na lista de sessões.
 */

/** Validade do token do app (`signOptions.expiresIn` do `AuthModule`). */
export const VALIDADE_TOKEN_APP_DIAS = 300;
export const VALIDADE_TOKEN_APP = `${VALIDADE_TOKEN_APP_DIAS}d`;

export type OrigemDoLogin = 'LOGIN' | 'PRIMEIRO_ACESSO';

export type Plataforma = 'ANDROID' | 'IOS' | 'WEB' | 'DESCONHECIDA';

/** Eventos do histórico de acessos da conta (`AcessoContaLog.tipo`). */
export type TipoEventoDeAcesso =
  /** Login com CPF e senha. */
  | 'LOGIN'
  /** Conta criada (ou retomada) pelo primeiro acesso, já com token. */
  | 'PRIMEIRO_ACESSO'
  /** CPF de conta existente com a senha errada. */
  | 'LOGIN_FALHOU'
  /** O próprio aparelho saiu da conta. */
  | 'LOGOUT'
  /** Sessão encerrada por outro caminho (ver `MotivoDeEncerramento`). */
  | 'SESSAO_ENCERRADA';

export type MotivoDeEncerramento =
  /** O associado saiu da conta naquele aparelho. */
  | 'LOGOUT'
  /** O associado encerrou a sessão a partir de outro aparelho. */
  | 'ENCERRADA_PELO_ASSOCIADO'
  /** Um usuário do painel encerrou a sessão. */
  | 'ENCERRADA_PELO_PAINEL'
  /** Novo login no mesmo aparelho (mesmo `dispositivoId`). */
  | 'SUBSTITUIDA_NO_MESMO_DISPOSITIVO'
  /** O associado trocou a própria senha (as OUTRAS sessões caem). */
  | 'SENHA_ALTERADA'
  /** Senha redefinida pelo painel ou por ADMIN (todas as sessões caem). */
  | 'SENHA_REDEFINIDA_POR_ADMIN';

/** O que o app informa no login (`dispositivo` no corpo). Tudo opcional. */
export interface DispositivoInformado {
  /** Identificador da instalação do app (UUID gerado e guardado pelo app). */
  id?: unknown;
  /** Nome dado pelo dono ("iPhone de Maria"). */
  nome?: unknown;
  /** Modelo ("iPhone 15", "SM-A546E"). */
  modelo?: unknown;
  fabricante?: unknown;
  /** "android" | "ios" | "web". Sem ele, a plataforma sai do User-Agent. */
  plataforma?: unknown;
  /** Versão do sistema ("18.1", "14"). */
  versaoSistema?: unknown;
  /** Versão do app ("2.4.0"). */
  versaoApp?: unknown;
}

/** Dispositivo já limpo, pronto para gravar. */
export interface DispositivoNormalizado {
  dispositivoId: string | null;
  nome: string | null;
  modelo: string | null;
  fabricante: string | null;
  plataforma: Plataforma;
  versaoSistema: string | null;
  versaoApp: string | null;
}

/** De onde veio a requisição (montado na borda HTTP). */
export interface ContextoDeAcesso {
  ip?: string | null;
  userAgent?: string | null;
  dispositivo?: DispositivoInformado | null;
}

/** Tamanhos das colunas (`prisma/schema.prisma`). */
export const LIMITES = {
  dispositivoId: 100,
  nome: 100,
  modelo: 100,
  fabricante: 60,
  versaoSistema: 40,
  versaoApp: 40,
  ip: 45,
  userAgent: 500,
} as const;

/**
 * Texto opcional, sem espaços nas pontas e cortado no tamanho da coluna.
 * Número vira texto (o app pode mandar a versão como número); objeto, lista
 * e vazio viram `null`. Informação de dispositivo nunca derruba o login.
 */
export function textoOpcional(valor: unknown, maximo: number): string | null {
  if (typeof valor === 'number' && Number.isFinite(valor)) {
    return String(valor).slice(0, maximo);
  }
  if (typeof valor !== 'string') return null;
  // Remove caracteres de controle (quebra de linha forjada no log/painel).
  // eslint-disable-next-line no-control-regex
  const limpo = valor.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return limpo ? limpo.slice(0, maximo) : null;
}

export function normalizarPlataforma(valor: unknown): Plataforma | null {
  const texto = typeof valor === 'string' ? valor.trim().toLowerCase() : '';
  if (texto === 'android') return 'ANDROID';
  if (texto === 'ios' || texto === 'ipados') return 'IOS';
  if (texto === 'web') return 'WEB';
  return null;
}

/**
 * Plataforma deduzida do User-Agent, para quando o app não informa (versões
 * antigas). O cliente HTTP do React Native manda `okhttp/x` no Android e
 * `<App>/<build> CFNetwork/x Darwin/y` no iOS.
 */
export function plataformaPeloUserAgent(
  userAgent: string | null | undefined,
): Plataforma {
  const ua = (userAgent ?? '').toLowerCase();
  if (!ua) return 'DESCONHECIDA';
  if (ua.includes('android') || ua.includes('okhttp')) return 'ANDROID';
  if (
    ua.includes('iphone') ||
    ua.includes('ipad') ||
    ua.includes('cfnetwork') ||
    ua.includes('darwin')
  ) {
    return 'IOS';
  }
  if (ua.includes('mozilla')) return 'WEB';
  return 'DESCONHECIDA';
}

export function normalizarDispositivo(
  dispositivo: DispositivoInformado | null | undefined,
  userAgent: string | null | undefined,
): DispositivoNormalizado {
  const d =
    dispositivo &&
    typeof dispositivo === 'object' &&
    !Array.isArray(dispositivo)
      ? dispositivo
      : {};
  return {
    dispositivoId: textoOpcional(d.id, LIMITES.dispositivoId),
    nome: textoOpcional(d.nome, LIMITES.nome),
    modelo: textoOpcional(d.modelo, LIMITES.modelo),
    fabricante: textoOpcional(d.fabricante, LIMITES.fabricante),
    plataforma:
      normalizarPlataforma(d.plataforma) ?? plataformaPeloUserAgent(userAgent),
    versaoSistema: textoOpcional(d.versaoSistema, LIMITES.versaoSistema),
    versaoApp: textoOpcional(d.versaoApp, LIMITES.versaoApp),
  };
}

/** IP como texto de até 45 caracteres, sem o prefixo IPv4-mapeado. */
export function normalizarIp(ip: string | null | undefined): string | null {
  const texto = textoOpcional(ip, 64);
  return texto ? texto.replace(/^::ffff:/, '').slice(0, LIMITES.ip) : null;
}

export function normalizarUserAgent(
  userAgent: string | null | undefined,
): string | null {
  return textoOpcional(userAgent, LIMITES.userAgent);
}

export function expiracaoDaSessao(criadaEm: Date): Date {
  return new Date(
    criadaEm.getTime() + VALIDADE_TOKEN_APP_DIAS * 24 * 60 * 60 * 1000,
  );
}

export interface EstadoDaSessao {
  userId: number;
  encerradaEm: Date | null;
  expiraEm: Date;
}

/** Sessão vale: não foi encerrada e o prazo do token não passou. */
export function sessaoEstaAtiva(sessao: EstadoDaSessao, agora: Date): boolean {
  return (
    sessao.encerradaEm === null && sessao.expiraEm.getTime() > agora.getTime()
  );
}

/**
 * Quem encerrou, em texto curto e auditável: `associado:<id>`,
 * `painel:<id>` (usuário do painel) ou `admin-app:<id>` (ADMIN legado do app).
 */
export function descreverAtor(ator: {
  tipo: 'associado' | 'painel' | 'admin-app';
  id: number | string;
}): string {
  return `${ator.tipo}:${String(ator.id)}`.slice(0, 60);
}

/** Quem trocou a senha (montado do JWT na borda HTTP). */
export interface AtorDaTrocaDeSenha {
  userId?: number | string;
  /** Presente só em token do painel. */
  adminRole?: string;
  /** Sessão do token que pediu a troca (ausente em token antigo). */
  sessaoId?: string;
}

export interface RevogacaoNaTrocaDeSenha {
  /** Sessão que continua valendo (a do próprio aparelho), ou `null`. */
  manter: string | null;
  motivo: Extract<
    MotivoDeEncerramento,
    'SENHA_ALTERADA' | 'SENHA_REDEFINIDA_POR_ADMIN'
  >;
  ator: string;
}

/**
 * Quais sessões caem quando a senha de `alvoUserId` é trocada:
 *
 * - o próprio associado trocou (token do app, mesmo id): caem as OUTRAS
 *   sessões e a do aparelho que trocou continua — o app segue usando o mesmo
 *   token depois do PATCH (inclusive na troca obrigatória do primeiro acesso);
 * - painel, ADMIN legado do app ou chamada sem ator: caem TODAS.
 *
 * "Esqueci minha senha" (`POST /auth/reset-password`) não passa por aqui: a
 * rota é pública e só pede o CPF, e revogar nela deixaria qualquer um
 * derrubar os aparelhos de outra pessoa. A revogação acontece quando o
 * associado troca a senha temporária (a troca é obrigatória no login).
 */
export function revogacaoNaTrocaDeSenha(
  alvoUserId: number,
  ator: AtorDaTrocaDeSenha | null | undefined,
): RevogacaoNaTrocaDeSenha {
  const idDoAtor = Number(ator?.userId);
  const proprioAssociado =
    !!ator &&
    !ator.adminRole &&
    Number.isInteger(idDoAtor) &&
    idDoAtor === alvoUserId;

  if (proprioAssociado) {
    return {
      manter: ator.sessaoId || null,
      motivo: 'SENHA_ALTERADA',
      ator: descreverAtor({ tipo: 'associado', id: alvoUserId }),
    };
  }

  const temId = !!ator && Number.isInteger(idDoAtor);
  return {
    manter: null,
    motivo: 'SENHA_REDEFINIDA_POR_ADMIN',
    ator: !temId
      ? 'sistema'
      : descreverAtor({
          tipo: ator.adminRole ? 'painel' : 'admin-app',
          id: idDoAtor,
        }),
  };
}

export interface Paginacao {
  pagina: number;
  porPagina: number;
  pular: number;
}

/** Página a partir de 1; até 100 itens por página (padrão 20). */
export function paginar(pagina: unknown, porPagina: unknown): Paginacao {
  const p = Math.max(1, Math.trunc(Number(pagina)) || 1);
  const n = Math.min(100, Math.max(1, Math.trunc(Number(porPagina)) || 20));
  return { pagina: p, porPagina: n, pular: (p - 1) * n };
}
