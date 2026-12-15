import { PrismaService } from 'src/database/prisma.service';
import { AlertaIgnicaoService } from 'src/notifications/services/alerta-ignicao.service';
import { AlertaVeiculoService } from 'src/notifications/services/alerta-veiculo.service';
import { ProdutorFalso } from 'src/notifications/testing/filas.falsas';
import { PushGatewayFalso } from 'src/notifications/testing/push-gateway.falso';
import { NOTIFICATION_QUEUE, PUSH_MASSA_QUEUE } from 'src/queue/filas';

/**
 * Alerta de ignição com o tipo já classificado (webhook da Lógica): a regra
 * de quem recebe é a do `AlertaVeiculoService`, e o job de "ligada" é
 * idêntico ao dele.
 */
describe('AlertaIgnicaoService', () => {
  const token = (n: number) => `ExponentPushToken[usuario-${n}]`;
  const vinculo = (
    userId: number,
    plate: string | null,
    doVeiculo: boolean | null,
    daConta: boolean,
  ) => ({
    userId,
    plate,
    notificacaoIgnicao: doVeiculo,
    user: { notificacaoIgnicao: daConta },
  });

  function prismaFalso() {
    return {
      userVehicle: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            vinculo(1, 'ABC1D23', true, false),
            vinculo(2, null, null, true),
            vinculo(3, 'XYZ9K88', true, true),
            vinculo(4, 'QQQ0A00', null, true),
            vinculo(5, 'OFF0A00', false, true),
            vinculo(6, 'OFF1A11', null, false),
          ]),
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: 1, expoPushToken: token(1), baseOrigin: 'MAIS_PRIME' },
          { id: 2, expoPushToken: token(2), baseOrigin: 'MAIS_PRIME_RS' },
          { id: 3, expoPushToken: 'lixo', baseOrigin: 'MAIS_PRIME' },
        ]),
      },
    };
  }

  function montar() {
    const prisma = prismaFalso();
    const produtor = new ProdutorFalso();
    const service = new AlertaIgnicaoService(
      prisma as unknown as PrismaService,
      new PushGatewayFalso(),
      produtor.comoProdutor(),
    );
    return { service, prisma, produtor };
  }

  it('"ligada" gera exatamente os jobs do alerta do webhook da M7', async () => {
    const novo = montar();
    const antigoProdutor = new ProdutorFalso();
    const antigo = new AlertaVeiculoService(
      prismaFalso() as unknown as PrismaService,
      new PushGatewayFalso(),
      antigoProdutor.comoProdutor(),
    );

    const r = await novo.service.disparar('9BW123', 'ligada', {
      chaveDoEvento: 'evento-1',
    });
    const rAntigo = await antigo.dispararNotificacaoVeiculoWebhook(
      '9BW123',
      32,
      null,
      { chaveDoEvento: 'evento-1' },
    );

    expect(r).toEqual(rAntigo);
    expect(r).toEqual({ sent: 2, skipped: 2 });
    expect(novo.produtor.jobs).toEqual(antigoProdutor.jobs);
    expect(novo.produtor.da(PUSH_MASSA_QUEUE)).toHaveLength(0);
  });

  it('"desligada": um job por usuário com token válido, na fila de alerta, com ignition off', async () => {
    const { service, produtor } = montar();

    const r = await service.disparar('9BW123', 'desligada', {
      chaveDoEvento: 'evento-2',
    });

    expect(r).toEqual({ sent: 2, skipped: 2 });
    expect(produtor.da(NOTIFICATION_QUEUE)).toEqual([
      expect.objectContaining({
        id: 'alerta-evento-2-1',
        nome: 'alerta-veiculo',
        dados: {
          userId: 1,
          expoPushToken: token(1),
          title: 'Ignição Desligada 🔑',
          body: 'A ignição do seu veículo (placa ABC1D23) foi desligada.',
          data: {
            chassi: '9BW123',
            plate: 'ABC1D23',
            ignition: 'off',
            eventType: 'ignition_off',
          },
        },
        opcoes: { base: 'MAIS_PRIME', jobId: 'alerta-evento-2-1' },
      }),
      expect.objectContaining({
        id: 'alerta-evento-2-2',
        dados: expect.objectContaining({
          userId: 2,
          body: 'A ignição do seu veículo (chassi 9BW123) foi desligada.',
        }),
        opcoes: { base: 'MAIS_PRIME_RS', jobId: 'alerta-evento-2-2' },
      }),
    ]);
  });

  it('cadastro sem placa usa a placa do evento', async () => {
    const { service, produtor } = montar();

    await service.disparar('9BW123', 'ligada', { placa: 'EVT1E11' });

    const doUsuario2 = produtor
      .da(NOTIFICATION_QUEUE)
      .find((j) => j.dados.userId === 2)!;
    expect(doUsuario2.dados).toMatchObject({
      body: 'A ignição do seu veículo (placa EVT1E11) foi ligada.',
      data: { plate: 'EVT1E11' },
    });
    // Quem tem placa no cadastro continua com a do cadastro.
    const doUsuario1 = produtor
      .da(NOTIFICATION_QUEUE)
      .find((j) => j.dados.userId === 1)!;
    expect(doUsuario1.dados.data.plate).toBe('ABC1D23');
  });

  it('a mesma chave de evento não enfileira o push duas vezes', async () => {
    const { service, produtor } = montar();

    await service.disparar('9BW123', 'ligada', { chaveDoEvento: 'evento-3' });
    await service.disparar('9BW123', 'ligada', { chaveDoEvento: 'evento-3' });

    expect(produtor.da(NOTIFICATION_QUEUE)).toHaveLength(2);
  });

  it('ninguém com o alerta ligado: nada enfileirado', async () => {
    const { service, prisma, produtor } = montar();
    prisma.userVehicle.findMany.mockResolvedValue([
      vinculo(5, 'OFF0A00', false, true),
    ]);

    await expect(service.disparar('9BW123', 'ligada')).resolves.toEqual({
      sent: 0,
      skipped: 0,
    });
    expect(prisma.user.findMany).not.toHaveBeenCalled();
    expect(produtor.jobs).toHaveLength(0);
  });

  it('falha ao enfileirar propaga', async () => {
    const { service, produtor } = montar();
    produtor.erro = new Error('Redis fora');

    await expect(service.disparar('9BW123', 'ligada')).rejects.toThrow(
      'Redis fora',
    );
  });
});
