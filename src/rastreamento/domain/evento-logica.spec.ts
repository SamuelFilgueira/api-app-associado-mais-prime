import {
  EVENTO_LOGICA_IGNICAO_DESLIGADA,
  EVENTO_LOGICA_IGNICAO_LIGADA,
  EVENTO_LOGICA_NAO_RECONHECIDO,
  JANELA_DE_REENVIO_MS,
  chassiSentinelaLogica,
  classificarEventoLogica,
  decidirEventoLogica,
  eventoCanonicoLogica,
  extrairEventosLogica,
  idDoJobDaEntregaLogica,
  tipoDoEventoCanonico,
  variantesDePlaca,
} from 'src/rastreamento/domain/evento-logica';

// Fixture sintética, só com a FORMA do payload da Lógica.
const payload = (mudancas: Record<string, unknown> = {}) => ({
  data: [
    {
      alertaId: 9001,
      veiculoId: 700123,
      clienteId: 800456,
      clientName: 'FULANO DE TESTE',
      clientDocument: '00000000000',
      userName: 'fulano',
      phone: '00000000000',
      vehicle: 'MARCA MODELO ABC1D23',
      vehicleBrand: 'MARCA',
      vehicleModel: 'MODELO',
      vehiclePlate: 'ABC1D23',
    },
  ],
  event: 'ABC1D23:IGNIÇÃO LIGADA',
  generalInstructions: 'IGNICAO_LIGADA|MAIS_PRIME',
  externalCampaignId: 9001,
  ...mudancas,
});

const AGORA = Date.UTC(2026, 11, 11, 12, 0, 0);

describe('evento-logica — classificação', () => {
  it.each([
    ['IGNICAO_LIGADA|MAIS_PRIME', 'ABC1D23:IGNIÇÃO LIGADA', 'IGNICAO_LIGADA'],
    [
      'IGNICAO_DESLIGADA|MAIS_PRIME',
      'ABC1D23:IGNIÇÃO DESLIGADA',
      'IGNICAO_DESLIGADA',
    ],
    ['ignicao_ligada', 'abc1d23:ignicao ligada', 'IGNICAO_LIGADA'],
    ['Ignição Desligada|HERTZ', undefined, 'IGNICAO_DESLIGADA'],
    [undefined, 'ABC1D23:IGNIÇÃO DESLIGADA', 'IGNICAO_DESLIGADA'],
    ['', 'ABC1D23:IGNIÇÃO LIGADA', 'IGNICAO_LIGADA'],
  ])('instruções %p + evento %p → %s', (instrucoes, evento, esperado) => {
    expect(classificarEventoLogica(instrucoes, evento)).toBe(esperado);
  });

  it('"desligada" não é lida como "ligada"', () => {
    expect(classificarEventoLogica('IGNICAO_DESLIGADA', undefined)).toBe(
      'IGNICAO_DESLIGADA',
    );
  });

  it('instruções e evento divergentes: sem tipo (alerta cadastrado errado)', () => {
    expect(
      classificarEventoLogica('IGNICAO_LIGADA|X', 'ABC1D23:IGNIÇÃO DESLIGADA'),
    ).toBeNull();
  });

  it.each([
    ['VELOCIDADE_EXCEDIDA|MAIS_PRIME', 'ABC1D23:VELOCIDADE EXCEDIDA'],
    ['ROMPIMENTO_ANCORA', 'ABC1D23:ROMPIMENTO ANCORA'],
    [undefined, undefined],
    [42, { a: 1 }],
  ])('alerta que não é de ignição (%p, %p): sem tipo', (instrucoes, evento) => {
    expect(classificarEventoLogica(instrucoes, evento)).toBeNull();
  });
});

describe('evento-logica — leitura do payload', () => {
  it('lê veículo, placa e tipo do payload real', () => {
    const [evento, ...resto] = extrairEventosLogica(payload(), AGORA);

    expect(resto).toHaveLength(0);
    expect(evento).toMatchObject({
      veiculoId: 700123,
      placa: 'ABC1D23',
      tipo: 'IGNICAO_LIGADA',
      recebidoEm: AGORA,
    });
    expect(evento.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it.each([
    null,
    undefined,
    'texto',
    42,
    [],
    {},
    { data: null },
    { data: 'x' },
    { data: [] },
    { data: [null, 'x', 7, []] },
    { data: [{ clientName: 'sem veículo nem placa' }] },
  ])('payload fora do formato (%p) → nenhum evento, sem lançar', (entrada) => {
    expect(extrairEventosLogica(entrada, AGORA)).toEqual([]);
  });

  it('veiculoId como texto numérico é aceito; inválido vira null (vale a placa)', () => {
    const [comTexto] = extrairEventosLogica(
      payload({ data: [{ veiculoId: '700123', vehiclePlate: 'ABC1D23' }] }),
      AGORA,
    );
    const [semId] = extrairEventosLogica(
      payload({ data: [{ veiculoId: 'abc', vehiclePlate: ' abc1d23 ' }] }),
      AGORA,
    );

    expect(comTexto.veiculoId).toBe(700123);
    expect(semId).toMatchObject({ veiculoId: null, placa: 'abc1d23' });
  });

  it('um evento por item de data, com hashes diferentes', () => {
    const eventos = extrairEventosLogica(
      payload({
        data: [
          { veiculoId: 1, vehiclePlate: 'AAA1A11' },
          { veiculoId: 2, vehiclePlate: 'BBB2B22' },
        ],
      }),
      AGORA,
    );

    expect(eventos.map((e) => e.veiculoId)).toEqual([1, 2]);
    expect(new Set(eventos.map((e) => e.hash)).size).toBe(2);
  });

  it('o hash identifica a ENTREGA: mesma chegada repete, outra chegada muda', () => {
    const [a] = extrairEventosLogica(payload(), AGORA);
    const [b] = extrairEventosLogica(payload(), AGORA);
    const [c] = extrairEventosLogica(payload(), AGORA + 1);

    expect(a.hash).toBe(b.hash);
    expect(c.hash).not.toBe(a.hash);
  });

  it('o hash não depende de dados pessoais do payload', () => {
    const [a] = extrairEventosLogica(payload(), AGORA);
    const [b] = extrairEventosLogica(
      payload({
        data: [
          {
            veiculoId: 700123,
            vehiclePlate: 'ABC1D23',
            clientName: 'OUTRO NOME',
            clientDocument: '11111111111',
          },
        ],
      }),
      AGORA,
    );

    expect(a.hash).toBe(b.hash);
  });

  it('id do job: sem ":" e estável para a mesma entrega', () => {
    const eventos = extrairEventosLogica(payload(), AGORA);
    const id = idDoJobDaEntregaLogica(eventos, AGORA);

    expect(id).toMatch(/^logica-[0-9a-f]{64}$/);
    expect(idDoJobDaEntregaLogica(eventos, AGORA)).toBe(id);
    expect(idDoJobDaEntregaLogica([], AGORA)).toMatch(/^logica-[0-9a-f]{64}$/);
    expect(idDoJobDaEntregaLogica([], AGORA)).not.toBe(
      idDoJobDaEntregaLogica([], AGORA + 1),
    );
  });
});

describe('evento-logica — coluna evento, placa e sentinela', () => {
  it('evento canônico vai e volta', () => {
    expect(eventoCanonicoLogica('IGNICAO_LIGADA')).toBe(
      EVENTO_LOGICA_IGNICAO_LIGADA,
    );
    expect(eventoCanonicoLogica('IGNICAO_DESLIGADA')).toBe(
      EVENTO_LOGICA_IGNICAO_DESLIGADA,
    );
    expect(eventoCanonicoLogica(null)).toBe(EVENTO_LOGICA_NAO_RECONHECIDO);

    expect(tipoDoEventoCanonico(EVENTO_LOGICA_IGNICAO_LIGADA)).toBe(
      'IGNICAO_LIGADA',
    );
    expect(tipoDoEventoCanonico(EVENTO_LOGICA_IGNICAO_DESLIGADA)).toBe(
      'IGNICAO_DESLIGADA',
    );
    expect(tipoDoEventoCanonico(EVENTO_LOGICA_NAO_RECONHECIDO)).toBeNull();
    // Texto da M7 nunca é confundido com evento da Lógica.
    expect(tipoDoEventoCanonico('Ignição Ligada')).toBeNull();
    expect(tipoDoEventoCanonico(null)).toBeNull();
  });

  it.each([
    ['ABC1D23', ['ABC1D23', 'ABC-1D23']],
    ['abc-1d23', ['ABC1D23', 'ABC-1D23']],
    [' abc 1234 ', ['ABC1234', 'ABC-1234']],
    ['AB123', ['AB123']],
    ['', []],
    [null, []],
    [undefined, []],
  ])('variantes de %p', (placa, esperado) => {
    expect(variantesDePlaca(placa)).toEqual(esperado);
  });

  it('sentinela: placa quando há; senão o id do veículo', () => {
    expect(chassiSentinelaLogica({ veiculoId: 7, placa: 'abc-1d23' })).toBe(
      'PLACA:ABC1D23',
    );
    expect(chassiSentinelaLogica({ veiculoId: 7, placa: null })).toBe(
      'VEICULO:7',
    );
  });
});

describe('evento-logica — reenvio e ordem', () => {
  const ligada = (recebidoEm: number) =>
    ({ tipo: 'IGNICAO_LIGADA', recebidoEm }) as const;
  const desligada = (recebidoEm: number) =>
    ({ tipo: 'IGNICAO_DESLIGADA', recebidoEm }) as const;

  it('primeiro evento do veículo: notifica', () => {
    expect(decidirEventoLogica(ligada(AGORA), null)).toBe('notificar');
  });

  it('mesmo tipo dentro da janela: duplicado', () => {
    expect(decidirEventoLogica(ligada(AGORA + 5_000), ligada(AGORA))).toBe(
      'duplicado',
    );
    expect(
      decidirEventoLogica(
        ligada(AGORA + JANELA_DE_REENVIO_MS - 1),
        ligada(AGORA),
      ),
    ).toBe('duplicado');
  });

  it('mesmo tipo fora da janela: notifica', () => {
    expect(
      decidirEventoLogica(ligada(AGORA + JANELA_DE_REENVIO_MS), ligada(AGORA)),
    ).toBe('notificar');
  });

  it('tipo diferente dentro da janela: notifica (ligou e desligou em seguida)', () => {
    expect(decidirEventoLogica(desligada(AGORA + 2_000), ligada(AGORA))).toBe(
      'notificar',
    );
    expect(decidirEventoLogica(ligada(AGORA + 2_000), desligada(AGORA))).toBe(
      'notificar',
    );
  });

  it('chegou depois de um evento mais novo já tratado: atrasado', () => {
    expect(decidirEventoLogica(ligada(AGORA), desligada(AGORA + 3_000))).toBe(
      'atrasado',
    );
    expect(decidirEventoLogica(ligada(AGORA), ligada(AGORA + 3_000))).toBe(
      'atrasado',
    );
  });
});
