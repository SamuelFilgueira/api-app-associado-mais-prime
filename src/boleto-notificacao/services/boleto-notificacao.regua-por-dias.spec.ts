/**
 * Régua POR DIAS (BOLETO_NOTIFICACAO_REGUA_DIAS), dia a dia, com a régua
 * inteira por trás — casos de uso e repositórios reais; SGA, Expo e trava são
 * dublês. Regra de exemplo: 10, 5 e 3 dias antes, no dia e 5 dias depois.
 */
import { Logger } from '@nestjs/common';
import { loadBoletoNotificacaoConfig } from 'src/boleto-notificacao/config/boleto-notificacao.config';
import { CODIGO_ETAPA_FORA_DA_REGUA } from 'src/boleto-notificacao/services/executar-regua.service';
import {
  boletoSga,
  consultaSga,
  montarRegua,
} from 'src/boleto-notificacao/testing/montar-regua';
import { addDays, formatDateISO, parseDateSga } from 'src/shared/date.util';

jest.mock('src/config/tenant.config', () => ({
  TENANT: { baseNames: ['HERTZ'], defaultBase: 'HERTZ' },
}));

const REGUA: NodeJS.ProcessEnv = {
  BOLETO_NOTIFICACAO_REGUA_DIAS: '-10,-5,-3,0,5',
  BOLETO_NOTIFICACAO_MSG_DM10_TITULO: 'Seu boleto de {mes} já está no app',
  BOLETO_NOTIFICACAO_MSG_DM10_CORPO: 'Oi, {nome}! Vence em {data}.',
  BOLETO_NOTIFICACAO_MSG_DM5_TITULO: 'Faltam 5 dias',
  BOLETO_NOTIFICACAO_MSG_DM5_CORPO:
    '{nome}, o boleto do {placa} vence em {data}.',
  BOLETO_NOTIFICACAO_MSG_DM3_TITULO: 'Faltam 3 dias',
  BOLETO_NOTIFICACAO_MSG_DM3_CORPO:
    '{nome}, o boleto de {mes} vence em {data}.',
  BOLETO_NOTIFICACAO_MSG_D0_TITULO: 'Seu boleto vence hoje',
  BOLETO_NOTIFICACAO_MSG_D0_CORPO: '{nome}, o boleto do {placa} vence hoje.',
  BOLETO_NOTIFICACAO_MSG_D5_TITULO: 'Boleto em aberto',
  BOLETO_NOTIFICACAO_MSG_D5_CORPO:
    '{nome}, o boleto de {mes} venceu em {data}.',
};

const CPF = '52998224725';
const dia = (d: number, mes = 8) => new Date(2026, mes, d);

interface PushCapturado {
  dia: string;
  tipo: string;
  to: string;
  titulo: string;
  corpo: string;
}

function criarHarness(env: NodeJS.ProcessEnv = REGUA) {
  const boletos: Array<ReturnType<typeof boletoSga>> = [];
  const consultas: Array<{ dia: string; inicio: string; fim: string }> = [];
  let diaAtual = '';

  // SGA simulado: o filtro do servidor (vencimento na janela + ABERTO) sobre
  // o estado ATUAL de cada boleto.
  const sgaClient = {
    listarAbertosPorVencimento: jest.fn(
      (_tenant: string, inicio: Date, fim: Date) => {
        consultas.push({
          dia: diaAtual,
          inicio: formatDateISO(inicio),
          fim: formatDateISO(fim),
        });
        return Promise.resolve(
          consultaSga(
            boletos.filter((b) => {
              const venc = parseDateSga(b.dataVencimento);
              return (
                b.codigoSituacaoBoleto === '2' &&
                !!venc &&
                venc >= inicio &&
                venc <= fim
              );
            }),
          ),
        );
      },
    ),
  };

  const regua = montarRegua({
    config: { get: () => loadBoletoNotificacaoConfig(env) },
    sgaClient,
  });

  const pushes: PushCapturado[] = [];
  regua.expo.sendPushNotificationsAsync.mockImplementation((mensagens) => {
    for (const m of mensagens) {
      pushes.push({
        dia: diaAtual,
        tipo: m.data.tipoMensagem,
        to: m.to,
        titulo: m.title,
        corpo: m.body,
      });
    }
    return Promise.resolve(
      mensagens.map((m) => ({ status: 'ok', id: `ticket:${m.to}` })),
    );
  });

  const h = {
    ...regua,
    boletos,
    consultas,
    pushes,
    registrarUsuario(cpf: string) {
      const token = `ExponentPushToken[${cpf.padStart(22, 'x')}]`;
      regua.prisma.usuarios.push({
        id: regua.prisma.usuarios.length + 1,
        cpf,
        isActive: true,
        baseOrigin: 'HERTZ',
        expoPushToken: token,
      });
      return token;
    },
    /** A régua do dia, como o agendamento roda: sem escolher etapas. */
    rodarDia(data: Date) {
      diaAtual = formatDateISO(data);
      return regua.service.executarRotina({
        dataReferencia: data,
        origem: 'AGENDADA',
      });
    },
    async rodarPeriodo(inicio: Date, fim: Date) {
      for (let d = new Date(inicio); d <= fim; d = addDays(d, 1)) {
        await h.rodarDia(d);
      }
    },
  };
  return h;
}

const resumo = (pushes: PushCapturado[]) =>
  pushes.map((p) => `${p.dia}:${p.tipo}`);

describe('Régua por dias — 10, 5 e 3 dias antes, no dia e 5 dias depois', () => {
  beforeEach(() => {
    for (const nivel of ['log', 'warn', 'error', 'debug'] as const) {
      jest.spyOn(Logger.prototype, nivel).mockImplementation(() => undefined);
    }
  });

  afterEach(() => jest.restoreAllMocks());

  it('JORNADA COMPLETA sem pagamento: exatamente 5 pushes, cada um no seu dia', async () => {
    const h = criarHarness();
    h.registrarUsuario(CPF);
    h.boletos.push(boletoSga({ dataVencimento: '2026-09-20' }));

    await h.rodarPeriodo(dia(1), dia(20, 9));

    expect(resumo(h.pushes)).toEqual([
      '2026-09-10:DM10',
      '2026-09-15:DM5',
      '2026-09-17:DM3',
      '2026-09-20:D0',
      '2026-09-25:D5',
    ]);
    expect(h.pushes.map((p) => [p.titulo, p.corpo])).toEqual([
      ['Seu boleto de Setembro já está no app', 'Oi, Kaio! Vence em 20/09.'],
      ['Faltam 5 dias', 'Kaio, o boleto do ABC1D23 vence em 20/09.'],
      ['Faltam 3 dias', 'Kaio, o boleto de Setembro vence em 20/09.'],
      ['Seu boleto vence hoje', 'Kaio, o boleto do ABC1D23 vence hoje.'],
      ['Boleto em aberto', 'Kaio, o boleto de Setembro venceu em 20/09.'],
    ]);
    // Um log por etapa, todos enviados, com a etapa gravada pelo nome do dia
    expect(
      h.prisma.logs.map((l) => `${l.tipoMensagem}:${l.statusEnvio}`),
    ).toEqual([
      'DM10:ENVIADO',
      'DM5:ENVIADO',
      'DM3:ENVIADO',
      'D0:ENVIADO',
      'D5:ENVIADO',
    ]);
  });

  it('UMA consulta ao SGA por dia, do dia mais atrasado ao mais adiantado da regra', async () => {
    const h = criarHarness();
    h.registrarUsuario(CPF);
    h.boletos.push(boletoSga({ dataVencimento: '2026-09-20' }));

    await h.rodarPeriodo(dia(10), dia(12));

    expect(h.consultas).toEqual([
      { dia: '2026-09-10', inicio: '2026-09-05', fim: '2026-09-20' },
      { dia: '2026-09-11', inicio: '2026-09-06', fim: '2026-09-21' },
      { dia: '2026-09-12', inicio: '2026-09-07', fim: '2026-09-22' },
    ]);
  });

  it('cada dia roda as 5 etapas configuradas — nenhuma das seis da régua padrão a mais', async () => {
    const h = criarHarness();

    const resultados = await h.rodarDia(dia(10));

    expect(resultados.map((r) => r.tipo)).toEqual([
      'DM10',
      'DM5',
      'DM3',
      'D0',
      'D5',
    ]);
    expect(resultados.map((r) => r.dataAlvo)).toEqual([
      '20/09/2026',
      '15/09/2026',
      '13/09/2026',
      '10/09/2026',
      '05/09/2026',
    ]);
    expect(resultados.every((r) => r.status === 'CONCLUIDA')).toBe(true);
    expect(h.prisma.execucoes.map((e) => e.tipoMensagem)).toEqual([
      'DM10',
      'DM5',
      'DM3',
      'D0',
      'D5',
    ]);
  });

  it('PAGAMENTO entre duas etapas: as seguintes não saem', async () => {
    const h = criarHarness();
    h.registrarUsuario(CPF);
    const boleto = boletoSga({ dataVencimento: '2026-09-20' });
    h.boletos.push(boleto);

    await h.rodarPeriodo(dia(1), dia(16));
    boleto.codigoSituacaoBoleto = '1';
    boleto.situacaoBoleto = 'BAIXADO';
    await h.rodarPeriodo(dia(17), dia(20, 9));

    expect(resumo(h.pushes)).toEqual(['2026-09-10:DM10', '2026-09-15:DM5']);
  });

  it('boleto gerado depois do primeiro dia da regra recebe só as etapas que ainda vêm', async () => {
    const h = criarHarness();
    h.registrarUsuario(CPF);

    await h.rodarPeriodo(dia(1), dia(13));
    h.boletos.push(boletoSga({ dataVencimento: '2026-09-20' })); // surge em 14/09
    await h.rodarPeriodo(dia(14), dia(30));

    expect(resumo(h.pushes)).toEqual([
      '2026-09-15:DM5',
      '2026-09-17:DM3',
      '2026-09-20:D0',
      '2026-09-25:D5',
    ]);
  });

  it('LIGAR A RÉGUA não dispara para quem já passou do dia: sem faixa de atraso', async () => {
    const h = criarHarness();
    const hoje = dia(20);
    // Um associado por boleto: atrasos de 1, 4, 6, 12 e 30 dias, e a vencer em 1, 4 e 8 dias
    const foraDosDias = [-1, -4, -6, -12, -30, 1, 4, 8];
    foraDosDias.forEach((deslocamento, i) => {
      const cpf = `1112223330${i}`;
      h.registrarUsuario(cpf);
      h.boletos.push(
        boletoSga({
          nossoNumero: `F${i}`,
          codigoAssociado: 100 + i,
          cpf,
          dataVencimento: formatDateISO(addDays(hoje, deslocamento)),
          veiculos: [{ codigo_veiculo: 100 + i, placa: `FOR${i}A00` }],
        }),
      );
    });
    // …e um com exatamente 5 dias de atraso
    const token = h.registrarUsuario(CPF);
    h.boletos.push(boletoSga({ dataVencimento: '2026-09-15' }));

    await h.rodarDia(hoje);

    expect(h.pushes).toHaveLength(1);
    expect(h.pushes[0]).toMatchObject({ tipo: 'D5', to: token });
  });

  it('rodar o mesmo dia de novo não reenvia (idempotência por associado × vencimento × etapa)', async () => {
    const h = criarHarness();
    h.registrarUsuario(CPF);
    h.boletos.push(boletoSga({ dataVencimento: '2026-09-20' }));

    await h.rodarDia(dia(10));
    const repeticao = await h.rodarDia(dia(10));

    expect(resumo(h.pushes)).toEqual(['2026-09-10:DM10']);
    expect(
      repeticao.find((r) => r.tipo === 'DM10')?.metricas.totalIdempotentes,
    ).toBe(1);
    expect(h.prisma.logs).toHaveLength(1);
  });

  it('dois boletos do mesmo associado no mesmo vencimento: um push só', async () => {
    const h = criarHarness();
    h.registrarUsuario(CPF);
    h.boletos.push(
      boletoSga({ dataVencimento: '2026-09-20' }),
      boletoSga({
        nossoNumero: '1002',
        dataVencimento: '2026-09-20',
        veiculos: [{ codigo_veiculo: 2, placa: 'XYZ9K88' }],
      }),
    );

    await h.rodarDia(dia(20));

    expect(resumo(h.pushes)).toEqual(['2026-09-20:D0']);
    expect(h.prisma.logs[0].quantidadeBoletos).toBe(2);
  });

  it('dias 6 e 20 são dias comuns: o filtro de contrato suspenso da régua padrão não se aplica', async () => {
    const h = criarHarness({
      BOLETO_NOTIFICACAO_REGUA_DIAS: '6,20',
      BOLETO_NOTIFICACAO_SITUACOES_SUSPENSO: 'INADIMPLENTE',
      BOLETO_NOTIFICACAO_MSG_D6_TITULO: 'Seis dias',
      BOLETO_NOTIFICACAO_MSG_D6_CORPO: 'corpo',
      BOLETO_NOTIFICACAO_MSG_D20_TITULO: 'Vinte dias',
      BOLETO_NOTIFICACAO_MSG_D20_CORPO: 'corpo',
    });
    h.registrarUsuario(CPF);
    h.boletos.push(
      boletoSga({
        dataVencimento: '2026-09-01',
        veiculos: [
          { codigo_veiculo: 1, placa: 'ABC1D23', situacao_veiculo: 'ATIVO' },
        ],
      }),
    );

    await h.rodarPeriodo(dia(1), dia(30));

    expect(resumo(h.pushes)).toEqual(['2026-09-07:D6', '2026-09-21:D20']);
    // A consulta cobre só o que a regra usa: 20 dias para trás, 6 no mínimo
    expect(h.consultas[0]).toEqual({
      dia: '2026-09-01',
      inicio: '2026-08-12',
      fim: '2026-08-26',
    });
  });

  it('dry-run mostra quem receberia, com o texto renderizado, sem enviar nem gravar', async () => {
    const h = criarHarness();
    h.registrarUsuario(CPF);
    h.boletos.push(boletoSga({ dataVencimento: '2026-09-13' }));

    const resultados = await h.service.executarManual({
      dataReferencia: dia(10),
      dryRun: true,
    });

    const dm3 = resultados.find((r) => r.tipo === 'DM3');
    expect(dm3?.status).toBe('DRY_RUN');
    expect(dm3?.amostraDestinatarios).toEqual([
      expect.objectContaining({
        vencimento: '13/09/2026',
        titulo: 'Faltam 3 dias',
        corpo: 'Kaio, o boleto de Setembro vence em 13/09.',
      }),
    ]);
    expect(h.pushes).toHaveLength(0);
    expect(h.prisma.logs).toHaveLength(0);
    expect(h.prisma.execucoes).toHaveLength(0);
  });

  it('etapa que não está na regra é recusada ANTES de consultar o SGA', async () => {
    const h = criarHarness();

    await expect(
      h.service.executarRotina({
        dataReferencia: dia(10),
        tipos: ['D0', 'D1'],
      }),
    ).rejects.toMatchObject({
      code: CODIGO_ETAPA_FORA_DA_REGUA,
      message:
        'Etapa(s) fora da régua configurada: D1 (etapas: DM10, DM5, DM3, D0, D5)',
    });
    expect(h.sgaClient.listarAbertosPorVencimento).not.toHaveBeenCalled();
    expect(h.trava.pedidos).toEqual([]);
  });

  it('execução manual de uma etapa só: a consulta ao SGA continua sendo a da regra inteira', async () => {
    const h = criarHarness();
    h.registrarUsuario(CPF);
    h.boletos.push(boletoSga({ dataVencimento: '2026-09-10' }));

    const resultados = await h.service.executarManual({
      dataReferencia: dia(10),
      tipos: ['D0'],
    });

    expect(resultados.map((r) => r.tipo)).toEqual(['D0']);
    expect(h.pushes.map((p) => p.tipo)).toEqual(['D0']);
    expect(h.consultas).toHaveLength(1);
    expect(h.consultas[0]).toMatchObject({
      inicio: '2026-09-05',
      fim: '2026-09-20',
    });
  });
});

describe('Régua padrão — a rotina sem BOLETO_NOTIFICACAO_REGUA_DIAS', () => {
  beforeEach(() => {
    for (const nivel of ['log', 'warn', 'error', 'debug'] as const) {
      jest.spyOn(Logger.prototype, nivel).mockImplementation(() => undefined);
    }
  });

  afterEach(() => jest.restoreAllMocks());

  it('roda as seis etapas de sempre, com a consulta de D-5 a D+60', async () => {
    const h = criarHarness({});

    const resultados = await h.rodarDia(dia(10));

    expect(resultados.map((r) => r.tipo)).toEqual([
      'DM5',
      'D0',
      'D1',
      'D5',
      'D6',
      'D20',
    ]);
    expect(h.consultas).toEqual([
      { dia: '2026-09-10', inicio: '2026-07-12', fim: '2026-09-15' },
    ]);
  });

  it('etapa de fora (DM10) também é recusada antes do SGA', async () => {
    const h = criarHarness({});

    await expect(
      h.service.executarRotina({ dataReferencia: dia(10), tipos: ['DM10'] }),
    ).rejects.toMatchObject({ code: CODIGO_ETAPA_FORA_DA_REGUA });
    expect(h.sgaClient.listarAbertosPorVencimento).not.toHaveBeenCalled();
  });
});
