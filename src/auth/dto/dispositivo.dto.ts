import { Allow } from 'class-validator';
import type { DispositivoInformado } from 'src/auth/domain/sessao-login';

/**
 * Dispositivo informado pelo app no login (rastreabilidade). Opcional e
 * tolerante de propósito: o campo é aceito sem validação de tipo e limpo em
 * `normalizarDispositivo` (texto curto, sem caracteres de controle). Um valor
 * inesperado vindo do app nunca pode impedir o login.
 *
 * Campos: `id` (UUID da instalação), `nome`, `modelo`, `fabricante`,
 * `plataforma` (android|ios|web), `versaoSistema`, `versaoApp`.
 */
export class DispositivoNoLogin {
  /**
   * `@Allow()` mantém o campo no corpo com o `ValidationPipe({ whitelist:
   * true })` sem impor formato.
   */
  @Allow()
  dispositivo?: DispositivoInformado;
}
