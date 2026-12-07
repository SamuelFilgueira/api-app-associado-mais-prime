import { loadBoletoNotificacaoConfig } from 'src/boleto-notificacao/config/boleto-notificacao.config';

jest.mock('src/config/tenant.config', () => ({
  TENANT: { baseNames: ['HERTZ'], defaultBase: 'HERTZ' },
}));

/** Título e corpo de cada etapa informada. */
const textos = (...etapas: string[]): NodeJS.ProcessEnv =>
  Object.fromEntries(
    etapas.flatMap((etapa) => [
      [`BOLETO_NOTIFICACAO_MSG_${etapa}_TITULO`, `título ${etapa}`],
      [`BOLETO_NOTIFICACAO_MSG_${etapa}_CORPO`, `corpo ${etapa} {nome}`],
    ]),
  );

describe('Configuração da régua de boletos', () => {
  describe('régua padrão (sem BOLETO_NOTIFICACAO_REGUA_DIAS)', () => {
    it('ambiente vazio: as seis etapas, os offsets e os textos de sempre', () => {
      const config = loadBoletoNotificacaoConfig({});

      expect(config.etapas).toEqual(['DM5', 'D0', 'D1', 'D5', 'D6', 'D20']);
      expect(config.dias).toBeUndefined();
      expect(config.variaveisIgnoradas).toBeUndefined();
      expect(config.offsets).toEqual({
        DM5: 5,
        D0: 0,
        D1: 1,
        D5: 5,
        D6: 6,
        D20: 20,
      });
      expect(config.alcanceD20).toBe(40);
      expect(config.situacoesContratoSuspenso).toEqual([]);
      expect(Object.keys(config.mensagens)).toEqual(config.etapas);
      expect(config.mensagens.D0).toEqual({
        titulo: 'Seu boleto vence hoje',
        corpo:
          '{nome}, o boleto da proteção do {placa} vence hoje. Pague em poucos toques pelo app e siga tranquilo.',
      });
      expect(config.mensagens.D5.corpo).toContain('proteção da MAIS PRIME');
    });

    it('offsets, alcance, suspenso e textos continuam vindo das mesmas variáveis', () => {
      const config = loadBoletoNotificacaoConfig({
        BOLETO_NOTIFICACAO_OFFSET_DM5: '3',
        BOLETO_NOTIFICACAO_OFFSET_D20: '30',
        BOLETO_NOTIFICACAO_D20_ALCANCE: '10',
        BOLETO_NOTIFICACAO_SITUACOES_SUSPENSO: 'INADIMPLENTE,INADIMPLENTE +90',
        BOLETO_NOTIFICACAO_MSG_D1_TITULO: 'Outro título',
      });

      expect(config.offsets).toMatchObject({ DM5: 3, D20: 30 });
      expect(config.alcanceD20).toBe(10);
      expect(config.situacoesContratoSuspenso).toEqual([
        'INADIMPLENTE',
        'INADIMPLENTE +90',
      ]);
      expect(config.mensagens.D1.titulo).toBe('Outro título');
      expect(config.mensagens.D1.corpo).toContain('ainda está em aberto');
    });

    it('variável em branco é o mesmo que ausente', () => {
      const config = loadBoletoNotificacaoConfig({
        BOLETO_NOTIFICACAO_REGUA_DIAS: '   ',
      });
      expect(config.dias).toBeUndefined();
      expect(config.etapas).toHaveLength(6);
    });
  });

  describe('régua por dias (BOLETO_NOTIFICACAO_REGUA_DIAS)', () => {
    const ETAPAS = ['DM10', 'DM5', 'DM3', 'D0', 'D5'];

    it('dias em qualquer ordem viram etapas em ordem crescente, com a distância ao vencimento', () => {
      const config = loadBoletoNotificacaoConfig({
        BOLETO_NOTIFICACAO_REGUA_DIAS: ' 5, 0,-3 , -10,-5 ',
        ...textos(...ETAPAS),
      });

      expect(config.dias).toEqual([-10, -5, -3, 0, 5]);
      expect(config.etapas).toEqual(ETAPAS);
      expect(config.offsets).toEqual({
        DM10: 10,
        DM5: 5,
        DM3: 3,
        D0: 0,
        D5: 5,
      });
      expect(Object.keys(config.mensagens)).toEqual(ETAPAS);
      expect(config.mensagens.DM10).toEqual({
        titulo: 'título DM10',
        corpo: 'corpo DM10 {nome}',
      });
      expect(config.variaveisIgnoradas).toEqual([]);
    });

    it('aceita sinal de mais e um dia só', () => {
      const config = loadBoletoNotificacaoConfig({
        BOLETO_NOTIFICACAO_REGUA_DIAS: '+2',
        ...textos('D2'),
      });
      expect(config.dias).toEqual([2]);
      expect(config.etapas).toEqual(['D2']);
    });

    it('não herda texto da régua padrão: etapa sem título ou corpo derruba o boot dizendo a variável', () => {
      expect(() =>
        loadBoletoNotificacaoConfig({
          BOLETO_NOTIFICACAO_REGUA_DIAS: '-5,0,5',
          ...textos('DM5'),
          BOLETO_NOTIFICACAO_MSG_D0_TITULO: 'Só o título',
        }),
      ).toThrow(
        'BOLETO_NOTIFICACAO_REGUA_DIAS: toda etapa da régua por dias precisa de título e corpo — defina BOLETO_NOTIFICACAO_MSG_D0_CORPO, BOLETO_NOTIFICACAO_MSG_D5_TITULO, BOLETO_NOTIFICACAO_MSG_D5_CORPO',
      );
    });

    it.each([
      ['-10,abc,0', '"abc" não é um dia'],
      ['-10,,0', '"" não é um dia'],
      ['1.5', '"1.5" não é um dia'],
      ['-61', '"-61" não é um dia'],
      ['61', '"61" não é um dia'],
      ['D5', '"D5" não é um dia'],
      ['- 5', '"- 5" não é um dia'],
    ])('valor inválido "%s" derruba o boot', (valor, trecho) => {
      expect(() =>
        loadBoletoNotificacaoConfig({ BOLETO_NOTIFICACAO_REGUA_DIAS: valor }),
      ).toThrow(trecho);
    });

    it('dia repetido derruba o boot (inclusive -0 e 0)', () => {
      expect(() =>
        loadBoletoNotificacaoConfig({
          BOLETO_NOTIFICACAO_REGUA_DIAS: '-5,0,-5',
        }),
      ).toThrow('o dia -5 aparece mais de uma vez');
      expect(() =>
        loadBoletoNotificacaoConfig({ BOLETO_NOTIFICACAO_REGUA_DIAS: '0,-0' }),
      ).toThrow('o dia 0 aparece mais de uma vez');
    });

    it('offsets, alcance e contrato suspenso da régua padrão não valem — e são listados como ignorados', () => {
      const config = loadBoletoNotificacaoConfig({
        BOLETO_NOTIFICACAO_REGUA_DIAS: '6,20',
        ...textos('D6', 'D20'),
        BOLETO_NOTIFICACAO_OFFSET_D6: '9',
        BOLETO_NOTIFICACAO_OFFSET_D1: 'não é número',
        BOLETO_NOTIFICACAO_D20_ALCANCE: '40',
        BOLETO_NOTIFICACAO_SITUACOES_SUSPENSO: 'INADIMPLENTE',
      });

      expect(config.offsets).toEqual({ D6: 6, D20: 20 });
      expect(config.alcanceD20).toBe(0);
      expect(config.situacoesContratoSuspenso).toEqual([]);
      expect(config.variaveisIgnoradas).toEqual([
        'BOLETO_NOTIFICACAO_OFFSET_D1',
        'BOLETO_NOTIFICACAO_OFFSET_D6',
        'BOLETO_NOTIFICACAO_D20_ALCANCE',
        'BOLETO_NOTIFICACAO_SITUACOES_SUSPENSO',
      ]);
    });

    it('o que não é da régua continua igual: horário, tipos de boleto, paginação e pausa', () => {
      const config = loadBoletoNotificacaoConfig({
        BOLETO_NOTIFICACAO_REGUA_DIAS: '0',
        ...textos('D0'),
        BOLETO_NOTIFICACAO_ENABLED: 'true',
        BOLETO_NOTIFICACAO_HORARIO: '9:30',
        BOLETO_NOTIFICACAO_CODIGOS_TIPO_BOLETO: '1,5',
      });

      expect(config).toMatchObject({
        enabled: true,
        horario: '09:30',
        cronPattern: '30 9 * * *',
        codigosTipoBoleto: ['1', '5'],
        quantidadePorPagina: 500,
        pausaEntrePaginasMs: 60_000,
        receiptsDelayMinutos: 15,
        tenants: ['HERTZ'],
      });
    });
  });
});
