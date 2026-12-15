import { Logger } from '@nestjs/common';
import { PrismaService } from 'src/database/prisma.service';
import { VeiculosSincronizacaoService } from 'src/sga/services/veiculos-sincronizacao.service';
import { PushTokenService } from 'src/notifications/services/push-token.service';
import { PushGatewayFalso } from 'src/notifications/testing/push-gateway.falso';
import { TEST_DATABASE_URL, describeComBanco } from './ambiente';

const MARCA = `it-push-token-${process.pid}`;
const TOKEN_DO_APARELHO = `ExponentPushToken[${MARCA}-aparelho]`;
const OUTRO_TOKEN = `ExponentPushToken[${MARCA}-outro]`;
const CHASSI = `IT${String(process.pid).padStart(8, '0')}`.slice(0, 17);

/**
 * Contra o MariaDB real: os `WHERE` que garantem "um aparelho, uma conta" no
 * token de push (com o índice da migration) e a posse do veículo no
 * indicador de revistoria.
 */
describeComBanco(
  'Banco real — token de push por aparelho e posse do veículo',
  () => {
    let prisma: PrismaService;
    let tokens: PushTokenService;
    let veiculos: VeiculosSincronizacaoService;
    let contaA: number;
    let contaB: number;

    const criarConta = async (sufixo: string, digito: string) => {
      const usuario = await prisma.user.create({
        data: {
          name: `${MARCA}-${sufixo}`,
          cpf: `${digito}${String(process.pid).padStart(10, '0')}`.slice(0, 11),
          email: `${MARCA}-${sufixo}@teste.local`,
          passwordHash: 'x',
          baseOrigin: 'MAIS_PRIME',
        },
      });
      return usuario.id;
    };
    const tokenDe = async (id: number) =>
      (await prisma.user.findUniqueOrThrow({ where: { id } })).expoPushToken;

    beforeAll(async () => {
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      process.env.DATABASE_URL = TEST_DATABASE_URL;
      prisma = new PrismaService();
      await prisma.$connect();
      tokens = new PushTokenService(prisma, new PushGatewayFalso());
      veiculos = new VeiculosSincronizacaoService(prisma);
      contaA = await criarConta('a', '6');
      contaB = await criarConta('b', '7');
    });

    afterAll(async () => {
      const ids = [contaA, contaB].filter((id) => id !== undefined);
      await prisma.userVehicle.deleteMany({ where: { userId: { in: ids } } });
      await prisma.user.deleteMany({ where: { id: { in: ids } } });
      await prisma.$disconnect();
      jest.restoreAllMocks();
    });

    beforeEach(async () => {
      await prisma.user.updateMany({
        where: { id: { in: [contaA, contaB] } },
        data: { expoPushToken: null },
      });
      await prisma.userVehicle.deleteMany({
        where: { userId: { in: [contaA, contaB] } },
      });
    });

    it('a migration criou o índice do token de push', async () => {
      const indices = await prisma.$queryRawUnsafe<{ Key_name: string }[]>(
        "SHOW INDEX FROM `user` WHERE Key_name = 'User_expoPushToken_idx'",
      );
      expect(indices).toHaveLength(1);
    });

    it('troca de conta no mesmo aparelho: o token passa para quem entrou e sai da conta anterior', async () => {
      await tokens.registrar(contaA, TOKEN_DO_APARELHO);
      expect(await tokenDe(contaA)).toBe(TOKEN_DO_APARELHO);

      await tokens.registrar(contaB, TOKEN_DO_APARELHO);

      expect(await tokenDe(contaA)).toBeNull();
      expect(await tokenDe(contaB)).toBe(TOKEN_DO_APARELHO);
    });

    it('registrar de novo o próprio token não tira o token de outra conta', async () => {
      await tokens.registrar(contaA, TOKEN_DO_APARELHO);
      await tokens.registrar(contaB, OUTRO_TOKEN);

      await tokens.registrar(contaA, TOKEN_DO_APARELHO);

      expect(await tokenDe(contaA)).toBe(TOKEN_DO_APARELHO);
      expect(await tokenDe(contaB)).toBe(OUTRO_TOKEN);
    });

    it('saída do app: apaga só o token do aparelho que saiu, e só da própria conta', async () => {
      await tokens.registrar(contaA, TOKEN_DO_APARELHO);
      await tokens.registrar(contaB, OUTRO_TOKEN);

      // B informa o token do aparelho de A: nada muda.
      await expect(tokens.remover(contaB, TOKEN_DO_APARELHO)).resolves.toEqual({
        success: true,
        removido: false,
      });
      expect(await tokenDe(contaA)).toBe(TOKEN_DO_APARELHO);
      expect(await tokenDe(contaB)).toBe(OUTRO_TOKEN);

      await expect(tokens.remover(contaA, TOKEN_DO_APARELHO)).resolves.toEqual({
        success: true,
        removido: true,
      });
      expect(await tokenDe(contaA)).toBeNull();
    });

    it('indicador de revistoria: a sincronização grava pela regra e a rota só alcança o veículo do próprio usuário', async () => {
      const veiculo = { chassi: CHASSI, placa: 'ITP1A23', codigo_veiculo: 1 };
      await veiculos.sincronizar(contaA, [veiculo], new Date(), () => true);
      await veiculos.sincronizar(contaB, [veiculo], new Date(), () => false);
      const flagDe = async (userId: number) =>
        (
          await prisma.userVehicle.findUniqueOrThrow({
            where: { userId_chassi: { userId, chassi: CHASSI } },
          })
        ).reinspectionRequired;
      expect(await flagDe(contaA)).toBe(true);
      expect(await flagDe(contaB)).toBe(false);

      // B marca o mesmo chassi: só a linha de B muda.
      await expect(
        veiculos.marcarRevistoria(contaB, CHASSI, true),
      ).resolves.toBe(1);
      await veiculos.marcarRevistoria(contaB, CHASSI, false);
      expect(await flagDe(contaA)).toBe(true);
      expect(await flagDe(contaB)).toBe(false);

      // Sincronizar sem a regra (outros chamadores) não mexe no indicador.
      await veiculos.sincronizar(contaA, [veiculo]);
      expect(await flagDe(contaA)).toBe(true);
    });
  },
);
