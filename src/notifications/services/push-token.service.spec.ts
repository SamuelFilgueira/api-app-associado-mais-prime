import { PrismaService } from 'src/database/prisma.service';
import { PushTokenService } from 'src/notifications/services/push-token.service';
import { PushGatewayFalso } from 'src/notifications/testing/push-gateway.falso';

/**
 * Token de push por aparelho: o mesmo token nunca fica em duas contas, e a
 * saída (logout) só apaga o token do aparelho que saiu.
 *
 * O "banco" guarda `id → token` e aplica os mesmos `WHERE` das consultas
 * (o comportamento contra o MariaDB real está em
 * `test/integracao/push-token.integration-spec.ts`).
 */
describe('PushTokenService', () => {
  const TOKEN_A = 'ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]';
  const TOKEN_B = 'ExponentPushToken[bbbbbbbbbbbbbbbbbbbbbb]';

  type Filtro = {
    id?: number | { not: number };
    expoPushToken?: string;
  };

  function montar(inicial: Record<number, string | null>) {
    const tokens = new Map<number, string | null>(
      Object.entries(inicial).map(([id, token]) => [Number(id), token]),
    );
    const casa = (id: number, where: Filtro): boolean => {
      if (typeof where.id === 'number' && where.id !== id) return false;
      if (typeof where.id === 'object' && where.id.not === id) return false;
      if (
        where.expoPushToken !== undefined &&
        tokens.get(id) !== where.expoPushToken
      ) {
        return false;
      }
      return true;
    };
    const prisma = {
      user: {
        findUnique: jest.fn(({ where }: { where: { id: number } }) =>
          Promise.resolve(tokens.has(where.id) ? { id: where.id } : null),
        ),
        update: jest.fn(
          ({
            where,
            data,
          }: {
            where: { id: number };
            data: { expoPushToken: string | null };
          }) => {
            tokens.set(where.id, data.expoPushToken);
            return Promise.resolve({});
          },
        ),
        updateMany: jest.fn(
          ({
            where,
            data,
          }: {
            where: Filtro;
            data: { expoPushToken: string | null };
          }) => {
            const ids = [...tokens.keys()].filter((id) => casa(id, where));
            ids.forEach((id) => tokens.set(id, data.expoPushToken));
            return Promise.resolve({ count: ids.length });
          },
        ),
      },
    };
    const service = new PushTokenService(
      prisma as unknown as PrismaService,
      new PushGatewayFalso(),
    );
    return { service, prisma, tokens };
  }

  describe('registrar', () => {
    it('troca de conta no mesmo aparelho: o token sai da conta anterior', async () => {
      const { service, tokens } = montar({ 1: TOKEN_A, 2: null });

      await expect(service.registrar(2, TOKEN_A)).resolves.toEqual({
        success: true,
        message: 'Token Expo registrado com sucesso.',
      });

      expect(tokens.get(1)).toBeNull();
      expect(tokens.get(2)).toBe(TOKEN_A);
    });

    it('registrar de novo o próprio token não mexe em ninguém', async () => {
      const { service, tokens } = montar({ 1: TOKEN_A, 2: TOKEN_B });

      await service.registrar(1, TOKEN_A);

      expect(tokens.get(1)).toBe(TOKEN_A);
      expect(tokens.get(2)).toBe(TOKEN_B);
    });

    it('token inválido ou conta inexistente: não tira o token de ninguém', async () => {
      const { service, prisma, tokens } = montar({ 1: TOKEN_A });

      await expect(service.registrar(1, 'lixo')).resolves.toMatchObject({
        success: false,
      });
      await expect(service.registrar(99, TOKEN_A)).resolves.toMatchObject({
        success: false,
      });

      expect(prisma.user.updateMany).not.toHaveBeenCalled();
      expect(tokens.get(1)).toBe(TOKEN_A);
    });
  });

  describe('remover (saída do app)', () => {
    it('apaga o token quando a conta ainda está com ele', async () => {
      const { service, tokens } = montar({ 1: TOKEN_A });

      await expect(service.remover(1, TOKEN_A)).resolves.toEqual({
        success: true,
        removido: true,
      });
      expect(tokens.get(1)).toBeNull();
    });

    it('conta já com o token de outro aparelho: nada é apagado', async () => {
      const { service, tokens } = montar({ 1: TOKEN_B });

      await expect(service.remover(1, TOKEN_A)).resolves.toEqual({
        success: true,
        removido: false,
      });
      expect(tokens.get(1)).toBe(TOKEN_B);
    });

    it('nunca apaga o token de outra conta', async () => {
      const { service, tokens } = montar({ 1: null, 2: TOKEN_A });

      await service.remover(1, TOKEN_A);

      expect(tokens.get(2)).toBe(TOKEN_A);
    });
  });
});
