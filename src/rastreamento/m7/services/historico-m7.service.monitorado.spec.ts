import { Logger, NotFoundException } from '@nestjs/common';
import type Redis from 'ioredis';
import { CacheService } from 'src/infra/cache/cache.service';
import { ContestacaoV2PdfKitService } from 'src/rastreamento/m7/pdf/contestacao-v2-pdfkit.service';
import { HistoricoPdfM7Service } from 'src/rastreamento/m7/pdf/historico-pdf-m7.service';
import { HistoricoM7Service } from 'src/rastreamento/m7/services/historico-m7.service';
import { M7ReverseGeocodeService } from 'src/rastreamento/m7/services/m7-reverse-geocode.service';
import { M7ViagensBuilderService } from 'src/rastreamento/m7/services/m7-viagens-builder.service';
import { RastreamentoM7 } from 'src/rastreamento/m7/services/rastreamento-m7';

/** Redis de mentira (só o que o `CacheService` usa), para o cache ser o de verdade. */
function redisEmMemoria() {
  const dados = new Map<string, string>();
  return {
    dados,
    get: jest.fn((chave: string) => Promise.resolve(dados.get(chave) ?? null)),
    set: jest.fn((chave: string, valor: string) => {
      dados.set(chave, valor);
      return Promise.resolve('OK');
    }),
    del: jest.fn((chave: string) =>
      Promise.resolve(dados.delete(chave) ? 1 : 0),
    ),
  };
}

const CNPJ = '00.000.000/0001-91';
const CHASSI = '9BWZZZ377VT004251';

/**
 * As telas de histórico chamam resumo, rotas e cada troca de período em
 * sequência. O código do monitorado (lido na `ultima-posicao` da M7) é o
 * mesmo em todas: uma ida à M7 basta, e a resposta ao app não muda.
 */
describe('HistoricoM7Service — código do monitorado em cache', () => {
  const rastreamentoM7 = {
    ultimaPosicaoM7: jest.fn(),
    executarComReautenticacao: jest.fn(),
  };
  let redis: ReturnType<typeof redisEmMemoria>;
  let service: HistoricoM7Service;

  const resumo = (chassi = CHASSI, base = 'MAIS_PRIME') =>
    service.obterResumo(
      CNPJ,
      chassi,
      '2026-12-01',
      '2026-12-02',
      base as never,
    );

  beforeEach(() => {
    jest.clearAllMocks();
    for (const nivel of ['log', 'warn', 'error', 'debug'] as const) {
      jest.spyOn(Logger.prototype, nivel).mockImplementation(() => undefined);
    }
    rastreamentoM7.ultimaPosicaoM7.mockResolvedValue({
      monitorado: 4321,
      identificador: 'ABC1D23',
    });
    // Trajetos da M7: nenhuma viagem no período.
    rastreamentoM7.executarComReautenticacao.mockResolvedValue({
      trajetos: [],
    });
    redis = redisEmMemoria();
    service = new HistoricoM7Service(
      {} as HistoricoPdfM7Service,
      {} as ContestacaoV2PdfKitService,
      {} as M7ReverseGeocodeService,
      new M7ViagensBuilderService({} as M7ReverseGeocodeService),
      rastreamentoM7 as unknown as RastreamentoM7,
      new CacheService(redis as unknown as Redis),
    );
  });

  afterAll(() => jest.restoreAllMocks());

  it('devolve o veículo com o código do monitorado, a placa e o chassi pedido', async () => {
    const resposta = await resumo();

    expect(resposta.veiculo).toEqual({
      codigo: 4321,
      placa: 'ABC1D23',
      chassi: CHASSI,
    });
    expect(resposta.periodo).toEqual({
      dataInicial: '2026-12-01',
      dataFinal: '2026-12-02',
    });
    expect(rastreamentoM7.ultimaPosicaoM7).toHaveBeenCalledWith(
      CNPJ,
      CHASSI,
      'MAIS_PRIME',
      false,
    );
  });

  it('consulta a última posição uma vez: resumo, rotas e novo resumo reaproveitam o código', async () => {
    const primeira = await resumo();
    await service.obterRotas(
      CNPJ,
      CHASSI,
      '2026-12-01',
      '2026-12-02',
      'MAIS_PRIME' as never,
    );
    const terceira = await resumo();

    expect(rastreamentoM7.ultimaPosicaoM7).toHaveBeenCalledTimes(1);
    // Os trajetos continuam sendo lidos na M7 a cada requisição.
    expect(rastreamentoM7.executarComReautenticacao).toHaveBeenCalledTimes(3);
    expect(terceira).toEqual(primeira);
  });

  it('guarda por base, CNPJ (só dígitos) e chassi', async () => {
    await resumo();

    expect([...redis.dados.keys()]).toEqual([
      `MAIS_PRIME:m7:monitorado:00000000000191:${CHASSI}`,
    ]);

    await resumo('9BWZZZ377VT009999');
    await resumo(CHASSI, 'MAIS_PRIME_RS');
    expect(rastreamentoM7.ultimaPosicaoM7).toHaveBeenCalledTimes(3);
  });

  it('veículo sem monitorado válido segue 404 e não entra no cache', async () => {
    rastreamentoM7.ultimaPosicaoM7.mockResolvedValue({
      identificador: 'ABC1D23',
    });

    await expect(resumo()).rejects.toBeInstanceOf(NotFoundException);
    await expect(resumo()).rejects.toBeInstanceOf(NotFoundException);

    expect(rastreamentoM7.ultimaPosicaoM7).toHaveBeenCalledTimes(2);
    expect(redis.dados.size).toBe(0);
    expect(rastreamentoM7.executarComReautenticacao).not.toHaveBeenCalled();
  });

  it('falha da M7 na última posição propaga e não entra no cache', async () => {
    const falha = new Error('M7 fora');
    rastreamentoM7.ultimaPosicaoM7.mockRejectedValueOnce(falha);

    await expect(resumo()).rejects.toBe(falha);
    expect(redis.dados.size).toBe(0);

    await expect(resumo()).resolves.toMatchObject({
      veiculo: { codigo: 4321 },
    });
  });
});
