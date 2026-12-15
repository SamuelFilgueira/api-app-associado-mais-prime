import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { TravaService } from 'src/infra/redis/trava.service';
import {
  AUTENTICACAO_DE_TESTE,
  bearer,
  clienteHttp,
  prepararSegredoDeTeste,
  tokenDoApp,
} from 'src/infra/auth/testing/jwt-de-teste';
import { ProdutorFalso } from 'src/notifications/testing/filas.falsas';
import { WEBHOOK_LOGICA_QUEUE } from 'src/queue/filas';
import { ProdutorDeFilas } from 'src/queue/produtor-de-filas.service';
import { RastreamentoLogicaController } from 'src/rastreamento/controllers/rastreamento-logica.controller';
import { LogicaTelemetriaService } from 'src/rastreamento/logica/services/logica-telemetria.service';
import { LogicaTelemetriaRepository } from 'src/rastreamento/repositories/logica-telemetria.repository';
import { VeiculoRastreamentoRepository } from 'src/rastreamento/repositories/veiculo-rastreamento.repository';
import { ComandoIgnicaoLogicaService } from 'src/rastreamento/services/comando-ignicao-logica.service';
import { BancoRastreamentoEmMemoria } from 'src/rastreamento/testing/banco-rastreamento.memoria';
import { TravaLivre } from 'src/rastreamento/testing/montar-rastreamento';

/**
 * Rotas do alerta de ignição da Lógica com os guards REAIS:
 *
 *  - o webhook só entra com o segredo configurado (`LOGICA_WEBHOOK_TOKEN`) —
 *    aberto, qualquer um dispararia push para os associados;
 *  - as rotas do app exigem JWT e, como todo o rastreamento, NÃO checam
 *    posse do veículo (decisão do dono do projeto);
 *  - a resposta ao app não diz qual provedor atende o veículo.
 */
describe('Rastreamento Lógica — webhook e alerta de ignição (segurança)', () => {
  const SEGREDO = 'segredo-do-webhook-da-logica';
  const CHASSI_DO_OUTRO = '9BWZZZ377VT004251';
  const VEICULO_ID = 700123;

  let app: INestApplication;
  let banco: BancoRastreamentoEmMemoria;
  let produtor: ProdutorFalso;
  let ambienteOriginal: NodeJS.ProcessEnv;
  let donoId: number;
  let curiosoId: number;

  const ativosNaLogica = new Set<number>();
  const logica = {
    veiculoPorChassi: jest.fn(),
    tiposAtivos: jest.fn(),
    adicionar: jest.fn(),
    remover: jest.fn(),
  };

  // Fixture sintética, só com a FORMA do payload da Lógica.
  const payload = {
    data: [
      {
        alertaId: 9001,
        veiculoId: VEICULO_ID,
        clienteId: 800456,
        clientName: 'FULANO DE TESTE',
        clientDocument: '00000000191',
        vehiclePlate: 'ABC1D23',
      },
    ],
    event: 'ABC1D23:IGNIÇÃO LIGADA',
    generalInstructions: 'IGNICAO_LIGADA|MAIS_PRIME',
    externalCampaignId: 9001,
  };

  const http = () => clienteHttp(app);
  const doCurioso = () =>
    bearer(tokenDoApp({ id: curiosoId, cpf: '52998224725' }));
  const jobs = () => produtor.da(WEBHOOK_LOGICA_QUEUE);

  beforeAll(async () => {
    ambienteOriginal = { ...process.env };
    prepararSegredoDeTeste();
    banco = new BancoRastreamentoEmMemoria();
    produtor = new ProdutorFalso();

    const modulo = await Test.createTestingModule({
      imports: [...AUTENTICACAO_DE_TESTE.imports],
      controllers: [RastreamentoLogicaController],
      providers: [
        ...AUTENTICACAO_DE_TESTE.providers,
        { provide: ProdutorDeFilas, useValue: produtor },
        {
          provide: ComandoIgnicaoLogicaService,
          useFactory: () =>
            new ComandoIgnicaoLogicaService(
              new VeiculoRastreamentoRepository(banco.prisma),
              new LogicaTelemetriaRepository(banco.prisma),
              logica as unknown as LogicaTelemetriaService,
              new TravaLivre() as unknown as TravaService,
            ),
        },
      ],
    }).compile();

    app = modulo.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    process.env = ambienteOriginal;
  });

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.LOGICA_WEBHOOK_TOKEN = SEGREDO;
    delete process.env.LOGICA_WEBHOOK_CABECALHO;

    produtor.jobs.length = 0;
    banco.usuarios = [];
    banco.veiculos = [];
    banco.comandos = [];
    banco.telemetrias = [];
    donoId = banco.comUsuario().id;
    curiosoId = banco.comUsuario().id;
    banco.comVeiculo({ userId: donoId, chassi: CHASSI_DO_OUTRO });

    ativosNaLogica.clear();
    logica.veiculoPorChassi.mockResolvedValue({
      id: VEICULO_ID,
      placa: 'ABC1D23',
      marca: 'M',
      modelo: 'X',
    });
    logica.tiposAtivos.mockImplementation(() =>
      Promise.resolve(new Set(ativosNaLogica)),
    );
    logica.adicionar.mockImplementation((_id: number, tipo: number) => {
      ativosNaLogica.add(tipo);
      return Promise.resolve();
    });
    logica.remover.mockImplementation((_id: number, tipo: number) => {
      ativosNaLogica.delete(tipo);
      return Promise.resolve();
    });
  });

  describe('POST /rastreamento/webhook-logica', () => {
    it('sem o cabeçalho de autenticação: 401 e nada enfileirado', async () => {
      await http()
        .post('/rastreamento/webhook-logica')
        .send(payload)
        .expect(401);

      expect(jobs()).toHaveLength(0);
    });

    it.each([
      ['segredo errado', 'outro-segredo'],
      ['segredo com sobra', `${SEGREDO}x`],
      ['prefixo do segredo', SEGREDO.slice(0, 10)],
      ['Bearer com segredo errado', 'Bearer outro-segredo'],
      ['vazio', ''],
      ['um espaço', ' '],
    ])('%s: 401 e nada enfileirado', async (_caso, valor) => {
      await http()
        .post('/rastreamento/webhook-logica')
        .set('Authorization', valor)
        .send(payload)
        .expect(401);

      expect(jobs()).toHaveLength(0);
    });

    it('JWT válido de associado NÃO vale como segredo do webhook', async () => {
      await http()
        .post('/rastreamento/webhook-logica')
        .set(doCurioso())
        .send(payload)
        .expect(401);

      expect(jobs()).toHaveLength(0);
    });

    it.each([undefined, '', '   '])(
      'segredo não configurado (%p): a rota recusa tudo',
      async (configurado) => {
        if (configurado === undefined) delete process.env.LOGICA_WEBHOOK_TOKEN;
        else process.env.LOGICA_WEBHOOK_TOKEN = configurado;

        for (const valor of [SEGREDO, '', ' ', 'undefined', 'Bearer ']) {
          await http()
            .post('/rastreamento/webhook-logica')
            .set('Authorization', valor)
            .send(payload)
            .expect(401);
        }
        await http()
          .post('/rastreamento/webhook-logica')
          .send(payload)
          .expect(401);

        expect(jobs()).toHaveLength(0);
      },
    );

    it.each([
      ['valor puro', SEGREDO],
      ['com Bearer', `Bearer ${SEGREDO}`],
      ['com bearer minúsculo', `bearer ${SEGREDO}`],
    ])(
      'segredo certo (%s): 200, enfileira o corpo inteiro com o instante da chegada',
      async (_caso, valor) => {
        const antes = Date.now();

        const resposta = await http()
          .post('/rastreamento/webhook-logica')
          .set('Authorization', valor)
          .send(payload)
          .expect(200);

        expect(jobs()).toHaveLength(1);
        const [job] = jobs();
        expect(resposta.body).toEqual({ queued: true, jobId: job.id });
        expect(job.id).toMatch(/^logica-[0-9a-f]{64}$/);
        expect(job.nome).toBe('logica-event');
        // Nenhum campo do payload é cortado pelo ValidationPipe.
        expect(job.dados.payload).toEqual(payload);
        expect(job.dados.recebidoEm).toBeGreaterThanOrEqual(antes);
        expect(job.dados.recebidoEm).toBeLessThanOrEqual(Date.now());
      },
    );

    it('corpo fora do formato é aceito e enfileirado (quem decide é o job)', async () => {
      await http()
        .post('/rastreamento/webhook-logica')
        .set('Authorization', SEGREDO)
        .send({ qualquer: 'coisa' })
        .expect(200);

      expect(jobs()).toHaveLength(1);
    });

    it('cabeçalho configurável: com LOGICA_WEBHOOK_CABECALHO, só ele vale', async () => {
      process.env.LOGICA_WEBHOOK_CABECALHO = 'X-Logica-Token';

      await http()
        .post('/rastreamento/webhook-logica')
        .set('Authorization', SEGREDO)
        .send(payload)
        .expect(401);
      await http()
        .post('/rastreamento/webhook-logica')
        .set('x-logica-token', SEGREDO)
        .send(payload)
        .expect(200);

      expect(jobs()).toHaveLength(1);
    });
  });

  describe('rotas do app', () => {
    it('sem JWT: 401 nas duas rotas, sem tocar na Lógica', async () => {
      await http()
        .post('/rastreamento/ignicao-logica')
        .send({ chassi: CHASSI_DO_OUTRO, evt_ign: true })
        .expect(401);
      await http()
        .get('/rastreamento/ignicao-logica-status')
        .query({ chassi: CHASSI_DO_OUTRO })
        .expect(401);

      expect(logica.veiculoPorChassi).not.toHaveBeenCalled();
    });

    it('o segredo do webhook NÃO vale como JWT', async () => {
      await http()
        .post('/rastreamento/ignicao-logica')
        .set('Authorization', `Bearer ${SEGREDO}`)
        .send({ chassi: CHASSI_DO_OUTRO, evt_ign: true })
        .expect(401);
    });

    it('sem checagem de posse: associado liga e desliga o alerta de chassi de outro', async () => {
      const ligar = await http()
        .post('/rastreamento/ignicao-logica')
        .set(doCurioso())
        .send({ chassi: CHASSI_DO_OUTRO, evt_ign: true })
        .expect(201);

      expect(ligar.body).toEqual({ notificacaoIgnicao: true });
      expect(banco.veiculo(CHASSI_DO_OUTRO)).toMatchObject({
        notificacaoIgnicao: true,
      });
      expect(logica.adicionar.mock.calls).toEqual([
        [VEICULO_ID, 1, 'MAIS_PRIME'],
        [VEICULO_ID, 4, 'MAIS_PRIME'],
      ]);

      const status = await http()
        .get('/rastreamento/ignicao-logica-status')
        .query({ chassi: CHASSI_DO_OUTRO })
        .set(doCurioso())
        .expect(200);
      // Só o estado: nem o provedor, nem o id do dono.
      expect(status.body).toEqual({ notificacaoIgnicao: true });

      const desligar = await http()
        .post('/rastreamento/ignicao-logica')
        .set(doCurioso())
        .send({ chassi: CHASSI_DO_OUTRO, evt_ign: false })
        .expect(201);

      expect(desligar.body).toEqual({ notificacaoIgnicao: false });
      expect(banco.veiculo(CHASSI_DO_OUTRO)).toMatchObject({
        notificacaoIgnicao: false,
      });
      // A auditoria registra QUEM comandou — sem recusar.
      expect(
        banco.comandos.map((c) => [c.userId, c.comando, c.valor, c.resultado]),
      ).toEqual([
        [curiosoId, 'IGNICAO', true, 'OK'],
        [curiosoId, 'IGNICAO', false, 'OK'],
      ]);
    });

    it('a base do token é a que vai à Lógica', async () => {
      await http()
        .post('/rastreamento/ignicao-logica')
        .set(
          bearer(
            tokenDoApp({
              id: donoId,
              cpf: '52998224725',
              baseOrigin: 'MAIS_PRIME_RS',
            }),
          ),
        )
        .send({ chassi: CHASSI_DO_OUTRO, evt_ign: true })
        .expect(201);

      expect(logica.veiculoPorChassi).toHaveBeenCalledWith(
        CHASSI_DO_OUTRO,
        'MAIS_PRIME_RS',
      );
    });

    it('campos a mais no corpo (cnpj, como na rota da M7) são ignorados', async () => {
      await http()
        .post('/rastreamento/ignicao-logica')
        .set(doCurioso())
        .send({ cnpj: '11222333000144', chassi: CHASSI_DO_OUTRO, evt_ign: 1 })
        .expect(201);
    });

    it.each([
      [{ evt_ign: true }],
      [{ chassi: '', evt_ign: true }],
      [{ chassi: CHASSI_DO_OUTRO }],
      [{ chassi: CHASSI_DO_OUTRO, evt_ign: 'talvez' }],
      [{ chassi: 'X'.repeat(101), evt_ign: true }],
    ])('corpo inválido %p: 400 sem tocar na Lógica', async (corpo) => {
      await http()
        .post('/rastreamento/ignicao-logica')
        .set(doCurioso())
        .send(corpo)
        .expect(400);

      expect(logica.veiculoPorChassi).not.toHaveBeenCalled();
    });

    it('status sem chassi: 400', async () => {
      await http()
        .get('/rastreamento/ignicao-logica-status')
        .set(doCurioso())
        .expect(400);
    });
  });
});
