import { Logger } from '@nestjs/common';
import { TravaService } from 'src/infra/redis/trava.service';
import { AlertaIgnicaoService } from 'src/notifications/services/alerta-ignicao.service';
import {
  ProdutorFalso,
  TravaFalsa,
} from 'src/notifications/testing/filas.falsas';
import { PushGatewayFalso } from 'src/notifications/testing/push-gateway.falso';
import { NOTIFICATION_QUEUE } from 'src/queue/filas';
import {
  EVENTO_LOGICA_IGNICAO_DESLIGADA,
  EVENTO_LOGICA_IGNICAO_LIGADA,
  EVENTO_LOGICA_NAO_RECONHECIDO,
  extrairEventosLogica,
} from 'src/rastreamento/domain/evento-logica';
import { extrairEventoM7 } from 'src/rastreamento/domain/evento-m7';
import { EventoLogicaRepository } from 'src/rastreamento/repositories/evento-logica.repository';
import { EventoWebhookRepository } from 'src/rastreamento/repositories/evento-webhook.repository';
import { LogicaTelemetriaRepository } from 'src/rastreamento/repositories/logica-telemetria.repository';
import { VeiculoRastreamentoRepository } from 'src/rastreamento/repositories/veiculo-rastreamento.repository';
import {
  ProcessarWebhookLogicaService,
  VeiculoEmProcessamentoError,
} from 'src/rastreamento/services/processar-webhook-logica.service';
import { BancoRastreamentoEmMemoria } from 'src/rastreamento/testing/banco-rastreamento.memoria';

const CHASSI = '9BWZZZ377VT004251';
const VEICULO_ID = 700123;
const PLACA = 'ABC1D23';
const CPF_DO_PAYLOAD = '00000000191';
const T0 = Date.UTC(2026, 11, 11, 12, 0, 0);

// Fixture sintética, só com a FORMA do payload da Lógica.
const payload = (
  tipo: 'LIGADA' | 'DESLIGADA' = 'LIGADA',
  mudancas: Record<string, unknown> = {},
) => ({
  data: [
    {
      alertaId: tipo === 'LIGADA' ? 9001 : 9002,
      veiculoId: VEICULO_ID,
      clienteId: 800456,
      clientName: 'FULANO DE TESTE',
      clientDocument: CPF_DO_PAYLOAD,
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
  ...mudancas,
});

function montar() {
  const banco = new BancoRastreamentoEmMemoria();
  const produtor = new ProdutorFalso();
  const trava = new TravaFalsa();
  const service = new ProcessarWebhookLogicaService(
    new EventoLogicaRepository(banco.prisma),
    new LogicaTelemetriaRepository(banco.prisma),
    new VeiculoRastreamentoRepository(banco.prisma),
    new AlertaIgnicaoService(
      banco.prisma,
      new PushGatewayFalso(),
      produtor.comoProdutor(),
    ),
    trava.comoTrava(),
  );

  const dono = banco.comUsuario({
    expoPushToken: 'ExponentPushToken[dono]',
    notificacaoIgnicao: true,
  });
  const veiculo = banco.comVeiculo({
    userId: dono.id,
    chassi: CHASSI,
    plate: PLACA,
    notificacaoIgnicao: true,
  });
  const cadastrarNaLogica = () =>
    banco.telemetrias.push({
      id: 9_000 + banco.telemetrias.length,
      veiculoId: VEICULO_ID,
      chassi: CHASSI,
      placa: PLACA,
      baseOrigin: 'MAIS_PRIME',
      ignicaoLigada: true,
      ignicaoDesligada: true,
    });

  const pushes = () => produtor.da(NOTIFICATION_QUEUE);
  const linhasDaLogica = () =>
    banco.eventos.filter((e) => e.provider === 'LOGICA');

  return {
    banco,
    produtor,
    trava,
    service,
    dono,
    veiculo,
    cadastrarNaLogica,
    pushes,
    linhasDaLogica,
  };
}

describe('ProcessarWebhookLogicaService', () => {
  it('ignição ligada: grava o payload inteiro com provider LOGICA e enfileira o push', async () => {
    const t = montar();
    t.cadastrarNaLogica();
    const corpo = payload('LIGADA');

    const r = await t.service.executar({ payload: corpo, recebidoEm: T0 });

    expect(r).toEqual({ resultados: ['processado'] });
    const [evento] = extrairEventosLogica(corpo, T0);
    expect(t.linhasDaLogica()).toEqual([
      expect.objectContaining({
        chassi: CHASSI,
        provider: 'LOGICA',
        evento: EVENTO_LOGICA_IGNICAO_LIGADA,
        tipoevento: null,
        payload: corpo,
        receivedAt: new Date(T0),
        processed: true,
        eventoHash: evento.hash,
      }),
    ]);
    expect(t.pushes()).toEqual([
      expect.objectContaining({
        id: `alerta-${evento.hash}-${t.dono.id}`,
        nome: 'alerta-veiculo',
        dados: {
          userId: t.dono.id,
          expoPushToken: 'ExponentPushToken[dono]',
          title: 'Ignição Ligada 🔑',
          body: `A ignição do seu veículo (placa ${PLACA}) foi ligada.`,
          data: {
            chassi: CHASSI,
            plate: PLACA,
            ignition: 'on',
            eventType: 'ignition_on',
          },
        },
        opcoes: expect.objectContaining({ base: 'MAIS_PRIME' }),
      }),
    ]);
  });

  it('ignição desligada: push com ignition off', async () => {
    const t = montar();
    t.cadastrarNaLogica();

    await t.service.executar({ payload: payload('DESLIGADA'), recebidoEm: T0 });

    expect(t.linhasDaLogica()[0]).toMatchObject({
      evento: EVENTO_LOGICA_IGNICAO_DESLIGADA,
      processed: true,
    });
    expect(t.pushes()).toHaveLength(1);
    expect(t.pushes()[0].dados).toMatchObject({
      title: 'Ignição Desligada 🔑',
      data: { ignition: 'off', eventType: 'ignition_off', plate: PLACA },
    });
  });

  it('nova tentativa do MESMO job: uma linha e um push', async () => {
    const t = montar();
    t.cadastrarNaLogica();
    const entrega = { payload: payload(), recebidoEm: T0 };

    await t.service.executar(entrega);
    const repeticao = await t.service.executar(entrega);

    expect(repeticao).toEqual({ resultados: ['duplicado'] });
    expect(t.linhasDaLogica()).toHaveLength(1);
    expect(t.pushes()).toHaveLength(1);
  });

  it('reenvio da Lógica em menos de 60 s: a entrega fica gravada, mas não gera outro push', async () => {
    const t = montar();
    t.cadastrarNaLogica();

    await t.service.executar({ payload: payload(), recebidoEm: T0 });
    const reenvio = await t.service.executar({
      payload: payload(),
      recebidoEm: T0 + 20_000,
    });

    expect(reenvio).toEqual({ resultados: ['duplicado'] });
    expect(t.linhasDaLogica().map((l) => l.processed)).toEqual([true, false]);
    expect(t.pushes()).toHaveLength(1);
  });

  it('mesmo tipo depois da janela: é evento novo', async () => {
    const t = montar();
    t.cadastrarNaLogica();

    await t.service.executar({ payload: payload(), recebidoEm: T0 });
    const depois = await t.service.executar({
      payload: payload(),
      recebidoEm: T0 + 60_000,
    });

    expect(depois).toEqual({ resultados: ['processado'] });
    expect(t.pushes()).toHaveLength(2);
  });

  it('ligada, desligada e ligada em seguida: três pushes', async () => {
    const t = montar();
    t.cadastrarNaLogica();

    await t.service.executar({ payload: payload('LIGADA'), recebidoEm: T0 });
    await t.service.executar({
      payload: payload('DESLIGADA'),
      recebidoEm: T0 + 5_000,
    });
    await t.service.executar({
      payload: payload('LIGADA'),
      recebidoEm: T0 + 10_000,
    });

    expect(t.pushes().map((p) => p.dados.data.ignition)).toEqual([
      'on',
      'off',
      'on',
    ]);
    expect(t.linhasDaLogica().map((l) => l.processed)).toEqual([
      true,
      true,
      true,
    ]);
  });

  it('evento que chega depois de um mais novo já tratado: descartado, sem push', async () => {
    const t = montar();
    t.cadastrarNaLogica();

    await t.service.executar({
      payload: payload('DESLIGADA'),
      recebidoEm: T0 + 5_000,
    });
    const atrasado = await t.service.executar({
      payload: payload('LIGADA'),
      recebidoEm: T0,
    });

    expect(atrasado).toEqual({ resultados: ['descartado'] });
    expect(t.pushes()).toHaveLength(1);
    expect(t.linhasDaLogica().map((l) => l.processed)).toEqual([true, false]);
  });

  it('veículo fora de LogicaTelemetria: resolve pela placa do cadastro local (com ou sem hífen)', async () => {
    const t = montar();
    t.veiculo.plate = 'ABC-1D23';

    const r = await t.service.executar({ payload: payload(), recebidoEm: T0 });

    expect(r).toEqual({ resultados: ['processado'] });
    expect(t.linhasDaLogica()[0]).toMatchObject({ chassi: CHASSI });
    expect(t.pushes()).toHaveLength(1);
  });

  it('placa que leva a dois chassis: não identifica ninguém — gravado com sentinela, sem push', async () => {
    const t = montar();
    const outro = t.banco.comUsuario({
      expoPushToken: 'ExponentPushToken[outro]',
      notificacaoIgnicao: true,
    });
    t.banco.comVeiculo({
      userId: outro.id,
      chassi: '9BWOUTRO000000001',
      plate: PLACA,
      notificacaoIgnicao: true,
    });

    const r = await t.service.executar({ payload: payload(), recebidoEm: T0 });

    expect(r).toEqual({ resultados: ['sem_veiculo'] });
    expect(t.linhasDaLogica()).toEqual([
      expect.objectContaining({
        chassi: `PLACA:${PLACA}`,
        processed: true,
        payload: payload(),
      }),
    ]);
    expect(t.pushes()).toHaveLength(0);
  });

  it('veículo desconhecido (sem cadastro e sem placa local): gravado, sem push', async () => {
    const t = montar();
    t.veiculo.plate = null;

    const r = await t.service.executar({ payload: payload(), recebidoEm: T0 });

    expect(r).toEqual({ resultados: ['sem_veiculo'] });
    expect(t.linhasDaLogica()[0]).toMatchObject({
      chassi: `PLACA:${PLACA}`,
      processed: true,
    });
    expect(t.pushes()).toHaveLength(0);
  });

  it('o veiculoId cadastrado prevalece sobre a placa', async () => {
    const t = montar();
    t.cadastrarNaLogica();
    // Outro veículo local com a mesma placa não confunde.
    const outro = t.banco.comUsuario({ notificacaoIgnicao: true });
    t.banco.comVeiculo({
      userId: outro.id,
      chassi: '9BWOUTRO000000001',
      plate: PLACA,
    });

    await t.service.executar({ payload: payload(), recebidoEm: T0 });

    expect(t.linhasDaLogica()[0]).toMatchObject({ chassi: CHASSI });
    expect(t.pushes().map((p) => p.dados.userId)).toEqual([t.dono.id]);
  });

  it('alerta desligado no veículo: evento tratado, sem push', async () => {
    const t = montar();
    t.cadastrarNaLogica();
    t.veiculo.notificacaoIgnicao = false;

    const r = await t.service.executar({ payload: payload(), recebidoEm: T0 });

    expect(r).toEqual({ resultados: ['processado'] });
    expect(t.linhasDaLogica()[0]).toMatchObject({ processed: true });
    expect(t.pushes()).toHaveLength(0);
  });

  it('cadastro local sem placa: o push usa a placa do evento', async () => {
    const t = montar();
    t.cadastrarNaLogica();
    t.veiculo.plate = null;

    await t.service.executar({ payload: payload(), recebidoEm: T0 });

    expect(t.pushes()[0].dados).toMatchObject({
      body: `A ignição do seu veículo (placa ${PLACA}) foi ligada.`,
      data: { plate: PLACA },
    });
  });

  it('alerta que não é de ignição: gravado como não reconhecido, sem push', async () => {
    const t = montar();
    t.cadastrarNaLogica();

    const r = await t.service.executar({
      payload: payload('LIGADA', {
        event: `${PLACA}:VELOCIDADE EXCEDIDA`,
        generalInstructions: 'VELOCIDADE_EXCEDIDA|MAIS_PRIME',
      }),
      recebidoEm: T0,
    });

    expect(r).toEqual({ resultados: ['nao_reconhecido'] });
    expect(t.linhasDaLogica()[0]).toMatchObject({
      evento: EVENTO_LOGICA_NAO_RECONHECIDO,
      processed: true,
    });
    expect(t.pushes()).toHaveLength(0);

    // E não conta como "último evento" na decisão do próximo.
    const seguinte = await t.service.executar({
      payload: payload('LIGADA'),
      recebidoEm: T0 + 1_000,
    });
    expect(seguinte).toEqual({ resultados: ['processado'] });
  });

  it.each([null, 'texto', {}, { data: [] }, { data: [{ clientName: 'x' }] }])(
    'payload sem veículo (%p): nada gravado, nada enviado, sem lançar',
    async (corpo) => {
      const t = montar();

      await expect(
        t.service.executar({ payload: corpo, recebidoEm: T0 }),
      ).resolves.toEqual({ resultados: [] });
      expect(t.banco.eventos).toHaveLength(0);
      expect(t.pushes()).toHaveLength(0);
    },
  );

  it('outro evento do mesmo veículo em andamento: o job falha para repetir', async () => {
    const t = montar();
    t.cadastrarNaLogica();
    const semTrava = new ProcessarWebhookLogicaService(
      new EventoLogicaRepository(t.banco.prisma),
      new LogicaTelemetriaRepository(t.banco.prisma),
      new VeiculoRastreamentoRepository(t.banco.prisma),
      {} as AlertaIgnicaoService,
      {
        tentar: () => Promise.resolve({ executou: false }),
      } as unknown as TravaService,
    );

    await expect(
      semTrava.executar({ payload: payload(), recebidoEm: T0 }),
    ).rejects.toBeInstanceOf(VeiculoEmProcessamentoError);
    expect(t.banco.eventos).toHaveLength(0);
  });

  it('a trava é por veículo da Lógica', async () => {
    const t = montar();
    t.cadastrarNaLogica();
    const chaves: string[] = [];
    const tentar = t.trava.tentar.bind(t.trava);
    t.trava.tentar = (chave, ttl, fn) => {
      chaves.push(chave);
      return tentar(chave, ttl, fn);
    };

    await t.service.executar({ payload: payload(), recebidoEm: T0 });

    expect(chaves).toEqual([`rastreamento:webhook-logica:${VEICULO_ID}`]);
  });

  it('falha ao enfileirar o push propaga e o evento NÃO fica processado; a repetição envia uma vez', async () => {
    const t = montar();
    t.cadastrarNaLogica();
    const entrega = { payload: payload(), recebidoEm: T0 };
    t.produtor.erro = new Error('Redis fora');

    await expect(t.service.executar(entrega)).rejects.toThrow('Redis fora');
    expect(t.linhasDaLogica().map((l) => l.processed)).toEqual([false]);

    t.produtor.erro = null;
    await expect(t.service.executar(entrega)).resolves.toEqual({
      resultados: ['processado'],
    });
    expect(t.linhasDaLogica().map((l) => l.processed)).toEqual([true]);
    expect(t.pushes()).toHaveLength(1);
  });

  it('erro de banco na gravação propaga e nenhum push sai', async () => {
    const t = montar();
    t.cadastrarNaLogica();
    t.banco.falharNaProxima('vehicleWebhookEvent', new Error('banco fora'));

    await expect(
      t.service.executar({ payload: payload(), recebidoEm: T0 }),
    ).rejects.toThrow('banco fora');
    expect(t.pushes()).toHaveLength(0);
  });

  it('vários veículos na mesma entrega: um evento por veículo', async () => {
    const t = montar();
    t.cadastrarNaLogica();
    const corpo = payload('LIGADA');
    corpo.data.push({
      ...corpo.data[0],
      veiculoId: 700999,
      vehiclePlate: 'ZZZ9Z99',
    });

    const r = await t.service.executar({ payload: corpo, recebidoEm: T0 });

    expect(r).toEqual({ resultados: ['processado', 'sem_veiculo'] });
    expect(t.linhasDaLogica().map((l) => l.chassi)).toEqual([
      CHASSI,
      'PLACA:ZZZ9Z99',
    ]);
    expect(t.pushes()).toHaveLength(1);
  });

  it('nenhum dado pessoal do payload vai para o log', async () => {
    const t = montar();
    const mensagens: string[] = [];
    const espioes = (['log', 'warn', 'error', 'debug'] as const).map((nivel) =>
      jest
        .spyOn(Logger.prototype, nivel)
        .mockImplementation((...args: unknown[]) => {
          mensagens.push(args.map(String).join(' '));
        }),
    );

    try {
      // Sem cadastro e com placa repetida: passa pelos caminhos que logam.
      t.veiculo.plate = null;
      await t.service.executar({ payload: payload(), recebidoEm: T0 });
      t.cadastrarNaLogica();
      await t.service.executar({ payload: payload(), recebidoEm: T0 + 1 });
      await t.service.executar({ payload: payload(), recebidoEm: T0 + 2 });
    } finally {
      espioes.forEach((e) => e.mockRestore());
    }

    const tudo = mensagens.join('\n');
    expect(mensagens.length).toBeGreaterThan(0);
    for (const sensivel of [
      CPF_DO_PAYLOAD,
      'FULANO DE TESTE',
      '21900000000',
      'fulano',
    ]) {
      expect(tudo).not.toContain(sensivel);
    }
  });

  describe('o fluxo da M7 não enxerga as linhas da Lógica', () => {
    const eventoM7 = {
      codigo: '900001',
      chassi: CHASSI,
      evento: 'Ignição Ligada',
      tipoevento: 32,
      enviado_em: '2026-08-31T13:00:00.000Z',
    };

    it('o último processado da M7 ignora eventos LOGICA do mesmo chassi', async () => {
      const t = montar();
      t.cadastrarNaLogica();
      await t.service.executar({ payload: payload(), recebidoEm: T0 });
      const m7 = new EventoWebhookRepository(t.banco.prisma);

      await expect(
        m7.ultimoProcessadoEm(extrairEventoM7(eventoM7)),
      ).resolves.toBeNull();
    });

    it('o último processado da Lógica ignora eventos da M7 do mesmo chassi', async () => {
      const t = montar();
      t.cadastrarNaLogica();
      const m7 = new EventoWebhookRepository(t.banco.prisma);
      const registro = await m7.registrar(extrairEventoM7(eventoM7), eventoM7);
      await m7.marcarProcessado(registro.id);

      await expect(
        new EventoLogicaRepository(t.banco.prisma).ultimoProcessado(CHASSI),
      ).resolves.toBeNull();
      // E o evento da Lógica segue normalmente.
      await expect(
        t.service.executar({ payload: payload(), recebidoEm: T0 }),
      ).resolves.toEqual({ resultados: ['processado'] });
      expect(t.banco.eventos.map((e) => e.provider)).toEqual(['M7', 'LOGICA']);
    });

    it('marcarProcessado da Lógica não toca linha da M7', async () => {
      const t = montar();
      const m7 = new EventoWebhookRepository(t.banco.prisma);
      const registro = await m7.registrar(extrairEventoM7(eventoM7), eventoM7);

      await expect(
        new EventoLogicaRepository(t.banco.prisma).marcarProcessado(
          registro.id,
        ),
      ).resolves.toBe(false);
      expect(t.banco.eventos[0].processed).toBe(false);
    });
  });
});
