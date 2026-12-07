import {
  janelaDaEtapa,
  janelaDeConsulta,
  simularJanelas,
} from 'src/boleto-notificacao/domain/regua-janelas';
import {
  etapasDaRegua,
  RegrasDeJanela,
  TIPOS_MENSAGEM,
  tipoDoDia,
} from 'src/boleto-notificacao/domain/regua-tipos';
import { formatDateBR } from 'src/shared/date.util';

/** 10, 5 e 3 dias antes, no dia e 5 dias depois. */
const POR_DIAS: RegrasDeJanela = {
  dias: [-10, -5, -3, 0, 5],
  offsets: { DM10: 10, DM5: 5, DM3: 3, D0: 0, D5: 5 },
  alcanceD20: 0,
};

const HOJE = new Date(2026, 11, 7);

describe('Régua por dias (regra pura, data injetada)', () => {
  it('cada dia vira uma etapa: DM<n> antes, D0 no dia, D<n> depois', () => {
    expect([-60, -10, -1, 0, 1, 5, 60].map(tipoDoDia)).toEqual([
      'DM60',
      'DM10',
      'DM1',
      'D0',
      'D1',
      'D5',
      'D60',
    ]);
    expect(etapasDaRegua(POR_DIAS)).toEqual(['DM10', 'DM5', 'DM3', 'D0', 'D5']);
  });

  it('sem `dias`, as etapas são as seis da régua padrão', () => {
    expect(etapasDaRegua({})).toBe(TIPOS_MENSAGEM);
  });

  it('a janela de cada etapa é UM dia: o vencimento a exatamente N dias de hoje', () => {
    const janelas = Object.fromEntries(
      etapasDaRegua(POR_DIAS).map((tipo) => [
        tipo,
        janelaDaEtapa(HOJE, tipo, POR_DIAS),
      ]),
    );
    expect(
      Object.fromEntries(
        Object.entries(janelas).map(([tipo, j]) => [tipo, j.descricao]),
      ),
    ).toEqual({
      DM10: '17/12/2026',
      DM5: '12/12/2026',
      DM3: '10/12/2026',
      D0: '07/12/2026',
      D5: '02/12/2026',
    });
    for (const janela of Object.values(janelas)) {
      expect(janela.inicio.getTime()).toBe(janela.fim.getTime());
    }
  });

  it('DM5 e D5 da régua por dias não herdam a faixa da régua padrão', () => {
    const padrao: RegrasDeJanela = {
      offsets: { DM5: 5, D0: 0, D1: 1, D5: 5, D6: 6, D20: 20 },
      alcanceD20: 40,
    };
    expect(janelaDaEtapa(HOJE, 'DM5', padrao).descricao).toBe(
      '08/12/2026 a 12/12/2026',
    );
    expect(janelaDaEtapa(HOJE, 'DM5', POR_DIAS).descricao).toBe('12/12/2026');
  });

  it('só a parte de data da referência conta', () => {
    const noite = janelaDaEtapa(
      new Date(2026, 11, 7, 23, 59, 59),
      'DM3',
      POR_DIAS,
    );
    expect(formatDateBR(noite.fim)).toBe('10/12/2026');
    expect(noite.fim.getHours()).toBe(0);
  });

  it('consulta única ao SGA: do dia mais atrasado ao mais adiantado da lista', () => {
    const consulta = janelaDeConsulta(HOJE, POR_DIAS);
    expect(formatDateBR(consulta.inicio)).toBe('02/12/2026');
    expect(formatDateBR(consulta.fim)).toBe('17/12/2026');
  });

  it('consulta única ao SGA: régua só de atraso ou só de antecedência não inclui hoje', () => {
    const soAtraso = janelaDeConsulta(HOJE, {
      ...POR_DIAS,
      dias: [1, 3],
    });
    expect(formatDateBR(soAtraso.inicio)).toBe('04/12/2026');
    expect(formatDateBR(soAtraso.fim)).toBe('06/12/2026');

    const soAntes = janelaDeConsulta(HOJE, { ...POR_DIAS, dias: [-7] });
    expect(formatDateBR(soAntes.inicio)).toBe('14/12/2026');
    expect(formatDateBR(soAntes.fim)).toBe('14/12/2026');
  });

  it('toda etapa cabe na janela da consulta', () => {
    const consulta = janelaDeConsulta(HOJE, POR_DIAS);
    for (const tipo of etapasDaRegua(POR_DIAS)) {
      const janela = janelaDaEtapa(HOJE, tipo, POR_DIAS);
      expect(janela.inicio >= consulta.inicio).toBe(true);
      expect(janela.fim <= consulta.fim).toBe(true);
    }
  });

  it('etapa que não está na régua configurada é erro, nas duas réguas', () => {
    expect(() => janelaDaEtapa(HOJE, 'D1', POR_DIAS)).toThrow(
      'Etapa D1 não faz parte da régua configurada',
    );
    expect(() =>
      janelaDaEtapa(HOJE, 'DM10', {
        offsets: { DM5: 5, D0: 0, D1: 1, D5: 5, D6: 6, D20: 20 },
        alcanceD20: 40,
      }),
    ).toThrow('Etapa DM10 não faz parte da régua configurada');
  });

  it('simulação do painel lista só as etapas configuradas, na ordem', () => {
    expect(simularJanelas(HOJE, POR_DIAS)).toEqual([
      { tipo: 'DM10', offset: 10, dataAlvo: '17/12/2026', gatilho: true },
      { tipo: 'DM5', offset: 5, dataAlvo: '12/12/2026', gatilho: true },
      { tipo: 'DM3', offset: 3, dataAlvo: '10/12/2026', gatilho: true },
      { tipo: 'D0', offset: 0, dataAlvo: '07/12/2026', gatilho: true },
      { tipo: 'D5', offset: 5, dataAlvo: '02/12/2026', gatilho: true },
    ]);
  });
});
