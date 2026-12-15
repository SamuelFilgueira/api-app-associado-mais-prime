/**
 * Texto do 429 quando o que estourou foi a janela da CONTA (o CPF do login,
 * o e-mail do painel). É a mensagem que o app e o painel mostram na caixa de
 * erro: diz quantas tentativas levaram ao bloqueio, quanto falta e o que
 * fazer para não esperar.
 *
 * O bloqueio por IP ou por usuário continua com a mensagem genérica — ali a
 * contagem não é de quem está lendo.
 */

export interface DadosDoBloqueio {
  /** Limite da janela que bloqueou (ex.: 5 senhas erradas). */
  limite: number;
  /** Quanto falta, já por extenso ("1 minuto", "37 minutos"). */
  espera: string;
}

export interface BloqueioDaConta {
  /**
   * Vai no corpo do 429 (`bloqueio`). É por ele que o cliente sabe que a
   * `message` foi escrita para quem está na tela.
   */
  motivo: string;
  mensagem: (dados: DadosDoBloqueio) => string;
}

export const MENSAGEM_GENERICA_DE_LIMITE =
  'Muitas requisições. Aguarde um instante e tente novamente.';

const plural = (n: number, um: string, varios: string) =>
  `${n} ${n === 1 ? um : varios}`;

/** Espera por extenso, arredondada para cima ("45 segundos", "37 minutos"). */
export function esperaPorExtenso(segundos: number): string {
  const s = Math.max(1, Math.ceil(segundos));
  if (s < 60) return plural(s, 'segundo', 'segundos');
  const minutos = Math.ceil(s / 60);
  if (minutos < 60) return plural(minutos, 'minuto', 'minutos');
  const horas = Math.floor(minutos / 60);
  const resto = minutos % 60;
  return resto === 0
    ? plural(horas, 'hora', 'horas')
    : `${plural(horas, 'hora', 'horas')} e ${plural(resto, 'minuto', 'minutos')}`;
}

/** Login do app (`POST /auth/login`): senha errada vezes demais. */
export const BLOQUEIO_LOGIN_APP: BloqueioDaConta = {
  motivo: 'LOGIN_BLOQUEADO',
  mensagem: ({ limite, espera }) =>
    `Após ${limite} tentativas incorretas, seu acesso foi bloqueado temporariamente. ` +
    `Tente novamente em ${espera}. ` +
    'Para redefinir a senha agora, entre em contato com o suporte.',
};

/** Login do painel administrativo. */
export const BLOQUEIO_LOGIN_PAINEL: BloqueioDaConta = {
  motivo: 'LOGIN_PAINEL_BLOQUEADO',
  mensagem: ({ limite, espera }) =>
    `Após ${limite} tentativas incorretas, o acesso ao painel foi bloqueado temporariamente. ` +
    `Tente novamente em ${espera} ou peça a um administrador para redefinir sua senha.`,
};

/** "Esqueci minha senha" (`POST /auth/reset-password`). */
export const BLOQUEIO_RECUPERACAO_DE_SENHA: BloqueioDaConta = {
  motivo: 'RECUPERACAO_DE_SENHA_BLOQUEADA',
  mensagem: ({ limite, espera }) =>
    `Você já pediu a recuperação de senha ${limite} vezes. ` +
    `Tente novamente em ${espera}. ` +
    'Para redefinir a senha agora, entre em contato com o suporte.',
};

/** Primeiro acesso (`POST /associado/primeiro-acesso`). */
export const BLOQUEIO_PRIMEIRO_ACESSO: BloqueioDaConta = {
  motivo: 'PRIMEIRO_ACESSO_BLOQUEADO',
  mensagem: ({ limite, espera }) =>
    `Você já tentou o primeiro acesso ${limite} vezes. ` +
    `Tente novamente em ${espera} ou entre em contato com o suporte.`,
};
