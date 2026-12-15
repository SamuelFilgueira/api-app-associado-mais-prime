import Redis from 'ioredis';
import { PrismaService } from 'src/database/prisma.service';
import { TravaService } from 'src/infra/redis/trava.service';
import { AlertaIgnicaoService } from 'src/notifications/services/alerta-ignicao.service';
import { NotificationsService } from 'src/notifications/services/notifications.service';
import { extrairEventosLogica } from 'src/rastreamento/domain/evento-logica';
import { extrairEventoM7 } from 'src/rastreamento/domain/evento-m7';
import { RastreamentoM7 } from 'src/rastreamento/m7/services/rastreamento-m7';
import { EventoLogicaRepository } from 'src/rastreamento/repositories/evento-logica.repository';
import { EventoWebhookRepository } from 'src/rastreamento/repositories/evento-webhook.repository';
import { LogicaTelemetriaRepository } from 'src/rastreamento/repositories/logica-telemetria.repository';
import { VeiculoRastreamentoRepository } from 'src/rastreamento/repositories/veiculo-rastreamento.repository';
import {
  ProcessarWebhookLogicaService,
  VeiculoEmProcessamentoError,
} from 'src/rastreamento/services/processar-webhook-logica.service';
import { ProcessarWebhookM7Service } from 'src/rastreamento/services/processar-webhook-m7.service';
import { TEST_DATABASE_URL, TEST_REDIS_URL, redisDeTeste } from './ambiente';

const MARCA = `it-rastr-lg-${process.pid}`;
const CHASSI = `ITLG${String(process.pid).padStart(8, '0')}00001`;
const VEICULO_ID = 1_900_000_000 + (process.pid % 100_000);
const PLACA = 'ITL0G11';
const T0 = Date.UTC(2026, 11, 11, 12, 0, 0);
const descreverComBancoERedis =
  TEST_DATABASE_URL && TEST_REDIS_URL ? describe : describe.skip;

/**
 * Webhook da Lógica contra o banco e o Redis REAIS, na MESMA tabela dos
 * eventos da M7 (`VehicleWebhookEvent`): o índice único do hash, a trava por
 * veículo e a coluna JSON são o que garante "um push por evento" — e as
 * linhas da Lógica não podem mudar o desfecho do fluxo da M7.
 */
descreverComBancoERedis(
  'Banco e Redis reais — webhook da Lógica (ignição) ao lado do da M7',
  () => {
    let prisma: PrismaService;
    let redis: Redis;
    let webhook: ProcessarWebhookLogicaService;
    let webhookM7: ProcessarWebhookM7Service;
    let telemetrias: LogicaTelemetriaRepository;
    let userId: number;
    const pushes: Array<{ chassi: string; tipo: string; chave?: string }> = [];
    const pushesM7: Array<{ chassi: string; chave?: string }> = [];

    // Fixtures sintéticas, só com a FORMA dos payloads.
    const payload = (tipo: 'LIGADA' | 'DESLIGADA' = 'LIGADA') => ({
      data: [
        {
          alertaId: tipo === 'LIGADA' ? 9001 : 9002,
          veiculoId: VEICULO_ID,
          clienteId: 800456,
          clientName: 'FULANO DE TESTE',
          clientDocument: '00000000191',
          userName: 'fulano',
          neighborhood: null,
          city: null,
          state: null,
          phone: '21900000000',
          vehicle: `MARCA MODELO ${PLACA}`,
          vehicleBrand: 'MARCA',
          vehicleModel: 'MODELO',
          vehiclePlate: PLACA,
        },
      ],
      event: `${PLACA}:IGNIÇÃO ${tipo}`,
      generalInstructions: `IGNICAO_${tipo}|MAIS_PRIME`,
      externalCampaignId: tipo === 'LIGADA' ? 9001 : 9002,
    });
    const eventoM7 = (mudancas: Record<string, unknown> = {}) => ({
      codigo: '900001',
      chassi: CHASSI,
      monitorado: '10',
      evento: 'Ignição Ligada',
      tipoevento: 32,
      titulo: 'Alerta',
      enviado_em: '2026-08-31T13:00:00.000Z',
      ...mudancas,
    });

    const linhas = (provider?: string) =>
      prisma.vehicleWebhookEvent.findMany({
        where: {
          OR: [{ chassi: CHASSI }, { chassi: `PLACA:${PLACA}` }],
          ...(provider ? { provider } : {}),
        },
        orderBy: { id: 'asc' },
      });
    const limparEventos = () =>
      prisma.vehicleWebhookEvent.deleteMany({
        where: { OR: [{ chassi: CHASSI }, { chassi: `PLACA:${PLACA}` }] },
      });

    beforeAll(async () => {
      process.env.DATABASE_URL = TEST_DATABASE_URL;
      prisma = new PrismaService();
      await prisma.$connect();
      redis = redisDeTeste();

      const usuario = await prisma.user.create({
        data: {
          name: MARCA,
          cpf: `6${String(process.pid).padStart(10, '0')}`.slice(0, 11),
          email: `${MARCA}@teste.local`,
          passwordHash: 'x',
          baseOrigin: 'MAIS_PRIME',
          notificacaoIgnicao: true,
        },
      });
      userId = usuario.id;
      await prisma.userVehicle.create({
        data: { userId, chassi: CHASSI, plate: PLACA },
      });

      const veiculos = new VeiculoRastreamentoRepository(prisma);
      const trava = new TravaService(redis);
      telemetrias = new LogicaTelemetriaRepository(prisma);

      webhook = new ProcessarWebhookLogicaService(
        new EventoLogicaRepository(prisma),
        telemetrias,
        veiculos,
        {
          disparar: (
            chassi: string,
            tipo: string,
            opcoes?: { chaveDoEvento?: string },
          ) => {
            pushes.push({ chassi, tipo, chave: opcoes?.chaveDoEvento });
            return Promise.resolve({ sent: 1, skipped: 0 });
          },
        } as unknown as AlertaIgnicaoService,
        trava,
      );
      webhookM7 = new ProcessarWebhookM7Service(
        new EventoWebhookRepository(prisma),
        veiculos,
        {
          dispararNotificacaoVeiculoWebhook: (
            chassi: string,
            _tipo: number | null,
            _evento: string | null,
            opcoes?: { chaveDoEvento?: string },
          ) => {
            pushesM7.push({ chassi, chave: opcoes?.chaveDoEvento });
            return Promise.resolve({ sent: 1, skipped: 0 });
          },
        } as unknown as NotificationsService,
        {
          processarWebhook: (corpo: unknown) => ({
            sucesso: true,
            mensagem: 'Webhook processado com sucesso',
            dados: { palyload: corpo },
          }),
        } as unknown as RastreamentoM7,
        trava,
      );
    });

    afterAll(async () => {
      await limparEventos();
      await prisma.logicaTelemetria.deleteMany({
        where: { veiculoId: VEICULO_ID },
      });
      await prisma.user
        .delete({ where: { id: userId } })
        .catch(() => undefined);
      await prisma.$disconnect();
      await redis.quit();
    });

    beforeEach(async () => {
      await limparEventos();
      await prisma.logicaTelemetria.deleteMany({
        where: { veiculoId: VEICULO_ID },
      });
      await telemetrias.gravar({
        veiculoId: VEICULO_ID,
        chassi: CHASSI,
        placa: PLACA,
        baseOrigin: 'MAIS_PRIME',
      });
      pushes.length = 0;
      pushesM7.length = 0;
    });

    it('a linha guarda o payload inteiro como JSON, com provider LOGICA e a hora da chegada', async () => {
      const corpo = payload();

      await expect(
        webhook.executar({ payload: corpo, recebidoEm: T0 }),
      ).resolves.toEqual({ resultados: ['processado'] });

      const [linha, ...resto] = await linhas();
      expect(resto).toHaveLength(0);
      expect(linha).toMatchObject({
        chassi: CHASSI,
        provider: 'LOGICA',
        evento: 'LOGICA:IGNICAO_LIGADA',
        tipoevento: null,
        processed: true,
        eventoHash: extrairEventosLogica(corpo, T0)[0].hash,
      });
      expect(linha.receivedAt.getTime()).toBe(T0);
      // Objeto JSON de verdade (não texto), com todos os campos que vieram.
      expect(linha.payload).toEqual(corpo);
      expect(pushes).toEqual([
        { chassi: CHASSI, tipo: 'ligada', chave: linha.eventoHash },
      ]);
    });

    it('dez execuções simultâneas da MESMA entrega: UMA linha e UM push', async () => {
      const entrega = { payload: payload(), recebidoEm: T0 };

      const resultados = await Promise.allSettled(
        Array.from({ length: 10 }, () => webhook.executar(entrega)),
      );

      const processados = resultados.filter(
        (r) =>
          r.status === 'fulfilled' && r.value.resultados[0] === 'processado',
      );
      expect(processados).toHaveLength(1);
      for (const r of resultados) {
        if (r.status === 'rejected') {
          expect(r.reason).toBeInstanceOf(VeiculoEmProcessamentoError);
        } else {
          expect(['processado', 'duplicado']).toContain(r.value.resultados[0]);
        }
      }
      expect(await linhas()).toHaveLength(1);
      expect(pushes).toHaveLength(1);

      // A nova tentativa de quem esbarrou na trava termina sem push.
      await expect(webhook.executar(entrega)).resolves.toEqual({
        resultados: ['duplicado'],
      });
      expect(pushes).toHaveLength(1);
    });

    it('dez reenvios simultâneos da Lógica (entregas diferentes, mesmo evento): UM push', async () => {
      const resultados = await Promise.allSettled(
        Array.from({ length: 10 }, (_, i) =>
          webhook.executar({ payload: payload(), recebidoEm: T0 + i }),
        ),
      );
      // Quem esbarrou na trava repete, como faria o job.
      for (const [i, r] of resultados.entries()) {
        if (r.status === 'rejected') {
          expect(r.reason).toBeInstanceOf(VeiculoEmProcessamentoError);
          await webhook.executar({ payload: payload(), recebidoEm: T0 + i });
        }
      }

      expect(pushes).toHaveLength(1);
      const gravadas = await linhas('LOGICA');
      // Toda entrega fica gravada; só a que gerou o push é marcada.
      expect(gravadas).toHaveLength(10);
      expect(gravadas.filter((l) => l.processed)).toHaveLength(1);
    });

    it('reenvio em menos de 60 s não gera push; depois da janela, gera', async () => {
      await webhook.executar({ payload: payload(), recebidoEm: T0 });
      const reenvio = await webhook.executar({
        payload: payload(),
        recebidoEm: T0 + 30_000,
      });
      const depois = await webhook.executar({
        payload: payload(),
        recebidoEm: T0 + 61_000,
      });

      expect(reenvio).toEqual({ resultados: ['duplicado'] });
      expect(depois).toEqual({ resultados: ['processado'] });
      expect(pushes).toHaveLength(2);
    });

    it('ligada, desligada e ligada em seguida: três pushes', async () => {
      await webhook.executar({ payload: payload('LIGADA'), recebidoEm: T0 });
      await webhook.executar({
        payload: payload('DESLIGADA'),
        recebidoEm: T0 + 4_000,
      });
      await webhook.executar({
        payload: payload('LIGADA'),
        recebidoEm: T0 + 8_000,
      });

      expect(pushes.map((p) => p.tipo)).toEqual([
        'ligada',
        'desligada',
        'ligada',
      ]);
      expect((await linhas()).map((l) => l.processed)).toEqual([
        true,
        true,
        true,
      ]);
    });

    it('veículo fora de LogicaTelemetria é resolvido pela placa do cadastro local', async () => {
      await prisma.logicaTelemetria.deleteMany({
        where: { veiculoId: VEICULO_ID },
      });

      await expect(
        webhook.executar({ payload: payload(), recebidoEm: T0 }),
      ).resolves.toEqual({ resultados: ['processado'] });
      expect((await linhas())[0]).toMatchObject({ chassi: CHASSI });
      expect(pushes).toHaveLength(1);
    });

    it('o banco recusa o segundo cadastro do mesmo veiculoId; gravar atualiza a linha', async () => {
      await expect(
        prisma.logicaTelemetria.create({
          data: { veiculoId: VEICULO_ID, chassi: 'OUTRO' },
        }),
      ).rejects.toMatchObject({ code: 'P2002' });

      await telemetrias.marcar(VEICULO_ID, { ignicaoLigada: true });
      await telemetrias.gravar({
        veiculoId: VEICULO_ID,
        chassi: CHASSI,
        placa: 'NOVA123',
        baseOrigin: 'MAIS_PRIME',
      });

      await expect(telemetrias.porVeiculoId(VEICULO_ID)).resolves.toEqual({
        veiculoId: VEICULO_ID,
        chassi: CHASSI,
        placa: 'NOVA123',
        baseOrigin: 'MAIS_PRIME',
        // O que está cadastrado na Lógica não é apagado pela regravação.
        ignicaoLigada: true,
        ignicaoDesligada: false,
      });
      await expect(telemetrias.porChassi(CHASSI)).resolves.toMatchObject({
        veiculoId: VEICULO_ID,
      });
    });

    describe('o fluxo da M7 com linhas da Lógica no mesmo chassi', () => {
      beforeEach(async () => {
        // Eventos da Lógica já tratados para o mesmo veículo.
        await webhook.executar({ payload: payload('LIGADA'), recebidoEm: T0 });
        await webhook.executar({
          payload: payload('DESLIGADA'),
          recebidoEm: T0 + 5_000,
        });
        pushes.length = 0;
      });

      it('o evento da M7 é processado e avisado como sempre', async () => {
        await expect(webhookM7.executar(eventoM7())).resolves.toMatchObject({
          resultado: 'processado',
        });

        expect(pushesM7).toEqual([
          { chassi: CHASSI, chave: extrairEventoM7(eventoM7()).hash },
        ]);
        const daM7 = await linhas('M7');
        expect(daM7).toHaveLength(1);
        expect(daM7[0]).toMatchObject({
          processed: true,
          tipoevento: 32,
          evento: 'Ignição Ligada',
        });
        // As linhas da Lógica continuam como estavam.
        expect((await linhas('LOGICA')).map((l) => l.processed)).toEqual([
          true,
          true,
        ]);
      });

      it('reentrega da M7 continua duplicada; evento antigo continua descartado', async () => {
        await webhookM7.executar(
          eventoM7({
            codigo: '900002',
            enviado_em: '2026-08-31T13:10:00.000Z',
          }),
        );

        const reentrega = await webhookM7.executar(
          eventoM7({
            codigo: '900002',
            enviado_em: '2026-08-31T13:10:00.000Z',
          }),
        );
        const atrasado = await webhookM7.executar(
          eventoM7({
            codigo: '900001',
            enviado_em: '2026-08-31T13:00:00.000Z',
          }),
        );
        const seguinte = await webhookM7.executar(
          eventoM7({
            codigo: '900003',
            enviado_em: '2026-08-31T13:20:00.000Z',
          }),
        );

        expect(reentrega.resultado).toBe('duplicado');
        expect(atrasado.resultado).toBe('descartado');
        expect(seguinte.resultado).toBe('processado');
        expect(pushesM7).toHaveLength(2);
        expect((await linhas('M7')).map((l) => l.processed)).toEqual([
          true,
          false,
          true,
        ]);
      });

      it('e o evento da Lógica seguinte não é afetado pelos da M7', async () => {
        await webhookM7.executar(eventoM7());

        await expect(
          webhook.executar({
            payload: payload('LIGADA'),
            recebidoEm: T0 + 10_000,
          }),
        ).resolves.toEqual({ resultados: ['processado'] });
        expect(pushes).toEqual([
          expect.objectContaining({ chassi: CHASSI, tipo: 'ligada' }),
        ]);
      });
    });
  },
);
