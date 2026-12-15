import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from 'src/database/prisma.service';
import { PushGateway } from 'src/integrations/expo/push.gateway';
import { mascararTokenPush } from 'src/notifications/domain/push-mensagem';

/**
 * Token de push do usuário: registro pelo app, saída do aparelho e limpeza
 * de token morto.
 *
 * O token identifica o APARELHO, e a conta guarda um token só. Por isso o
 * mesmo token nunca fica em duas contas: quem registra por último fica com
 * ele (trocou de conta no mesmo aparelho) e a outra conta deixa de receber
 * push ali.
 */
@Injectable()
export class PushTokenService {
  private readonly logger = new Logger(PushTokenService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: PushGateway,
  ) {}

  /**
   * Registra o token do aparelho. Contrato da rota: token inválido ou
   * usuário inexistente respondem 200 com `success: false`.
   */
  async registrar(
    userId: number,
    expoPushToken: string,
  ): Promise<{ success: boolean; message: string }> {
    if (!this.gateway.tokenValido(expoPushToken)) {
      this.logger.warn(
        `[Token] expoPushToken inválido para user ${userId}: ${mascararTokenPush(expoPushToken)}`,
      );
      return { success: false, message: 'Token Expo inválido.' };
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });
    if (!user) {
      return {
        success: false,
        message: `Usuario com ID ${userId} nao encontrado no banco.`,
      };
    }

    // O aparelho passou para esta conta: tira o token de qualquer outra.
    // Sem isto, o push da conta anterior (ignição, boleto) continuaria
    // chegando ao aparelho de quem entrou depois.
    const { count } = await this.prisma.user.updateMany({
      where: { expoPushToken, id: { not: userId } },
      data: { expoPushToken: null },
    });
    if (count > 0) {
      this.logger.log(
        `[Token] token ${mascararTokenPush(expoPushToken)} saiu de ${count} outra(s) conta(s) ao ser registrado pelo user ${userId}`,
      );
    }

    await this.prisma.user.update({
      where: { id: userId },
      data: { expoPushToken },
    });
    return { success: true, message: 'Token Expo registrado com sucesso.' };
  }

  /**
   * O associado saiu do app neste aparelho: a conta deixa de receber push
   * nele. Só apaga se a conta ainda estiver com ESTE token — o de outro
   * aparelho, registrado depois, fica.
   */
  async remover(
    userId: number,
    expoPushToken: string,
  ): Promise<{ success: boolean; removido: boolean }> {
    const removido = await this.apagarSeAindaFor(
      userId,
      expoPushToken,
      'saida',
    );
    return { success: true, removido };
  }

  /**
   * O provedor disse que o aparelho não recebe mais push neste token
   * (`DeviceNotRegistered`). Apaga só se o usuário ainda estiver com ESTE
   * token: se ele já registrou outro (reinstalou o app), o novo fica.
   * Devolve se apagou.
   */
  async apagarSeAindaFor(
    userId: number,
    tokenMorto: string,
    motivo: 'morto' | 'saida' = 'morto',
  ): Promise<boolean> {
    const { count } = await this.prisma.user.updateMany({
      where: { id: userId, expoPushToken: tokenMorto },
      data: { expoPushToken: null },
    });
    if (count === 1) {
      const descricao =
        motivo === 'morto' ? 'token morto apagado' : 'token removido na saída';
      this.logger.log(
        `[Token] ${descricao} do user ${userId}: ${mascararTokenPush(tokenMorto)}`,
      );
    }
    return count === 1;
  }
}
