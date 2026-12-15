import { LogicaAuthService } from 'src/rastreamento/logica/services/logica-auth.service';
import { LogicaTelemetriaService } from 'src/rastreamento/logica/services/logica-telemetria.service';
import { TrajetosService } from 'src/rastreamento/logica/services/trajetos.service';
import { prepararCredenciaisDeTeste } from 'src/rastreamento/testing/montar-rastreamento';
import { IntegrationError } from 'src/shared/erros/erros';
import { TenantCredentialsRegistry } from 'src/shared/tenant/tenant-credentials.registry';

// O prefixo `mock` é o que o Jest exige para a fábrica enxergar as variáveis.
const mockPost = jest.fn();
const mockGet = jest.fn();
jest.mock('axios', () => ({
  __esModule: true,
  default: {
    post: (...args: unknown[]): unknown => mockPost(...args),
    get: (...args: unknown[]): unknown => mockGet(...args),
  },
}));

const URL_BASE = 'https://logica.teste.local/mobile';
const BASE = 'MAIS_PRIME';

describe('LogicaTelemetriaService', () => {
  let restaurarAmbiente: () => void;

  const auth = {
    obterTokenInicial: jest.fn(),
    renovarToken: jest.fn(),
  };
  const trajetos = { buscarVeiculoPorChassi: jest.fn() };
  let service: LogicaTelemetriaService;

  const corpoDe = (chamada: number): Record<string, string> =>
    Object.fromEntries(
      (mockPost.mock.calls[chamada][1] as URLSearchParams).entries(),
    );

  beforeEach(() => {
    jest.clearAllMocks();
    restaurarAmbiente = prepararCredenciaisDeTeste();
    process.env.LOGICA_API_BASE_URL = `${URL_BASE}/`;
    auth.obterTokenInicial.mockResolvedValue('sessao-1');
    auth.renovarToken.mockResolvedValue('sessao-2');
    service = new LogicaTelemetriaService(
      auth as unknown as LogicaAuthService,
      trajetos as unknown as TrajetosService,
      new TenantCredentialsRegistry(),
    );
  });

  afterEach(() => restaurarAmbiente());

  it('adicionar: POST form-urlencoded com token, veiculoId e tipo, com timeout', async () => {
    mockPost.mockResolvedValue({
      data: { logado: true, sucesso: true, mensagem: 'ok' },
    });

    await service.adicionar(700123, 1, BASE);

    expect(mockPost).toHaveBeenCalledTimes(1);
    const [url, , opcoes] = mockPost.mock.calls[0];
    expect(url).toBe(`${URL_BASE}/addTelemetria`);
    expect(corpoDe(0)).toEqual({
      token: 'sessao-1',
      veiculoId: '700123',
      tipo: '1',
    });
    expect(opcoes).toMatchObject({
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      timeout: 15_000,
    });
    // O token inicial é o da base, não o de outra.
    expect(auth.obterTokenInicial).toHaveBeenCalledWith(BASE, 'logica-token');
    expect(auth.renovarToken).not.toHaveBeenCalled();
  });

  it('resposta real da Lógica não traz `logado`: sucesso:true basta, inclusive no cadastro repetido', async () => {
    // Forma conferida na API em 2026-12-11: o `addTelemetria` de um tipo que
    // já está ativo responde igual ao primeiro, e a lista não muda.
    mockPost.mockResolvedValue({
      data: {
        mensagem: 'Alerta de ignição adicionado com sucesso.',
        sucesso: true,
      },
    });

    await expect(service.adicionar(700123, 1, BASE)).resolves.toBeUndefined();
    await expect(service.adicionar(700123, 1, BASE)).resolves.toBeUndefined();
    expect(auth.renovarToken).not.toHaveBeenCalled();
  });

  it('sessão vencida na lista vem como lista vazia com logado:false: renova, não trata como "nada ativo"', async () => {
    mockGet
      .mockResolvedValueOnce({ data: { lista: [], logado: false } })
      .mockResolvedValueOnce({
        data: {
          logado: true,
          lista: [{ id: 1, nome: 'Ignição Ligada', ativo: true, tipo: 1 }],
        },
      });

    await expect(service.tiposAtivos(700123, BASE)).resolves.toEqual(
      new Set([1]),
    );
    expect(auth.renovarToken).toHaveBeenCalledTimes(1);
  });

  it('remover: mesma forma, em /removeTelemetria', async () => {
    mockPost.mockResolvedValue({ data: { logado: true, sucesso: true } });

    await service.remover(700123, 4, BASE);

    expect(mockPost.mock.calls[0][0]).toBe(`${URL_BASE}/removeTelemetria`);
    expect(corpoDe(0)).toMatchObject({ veiculoId: '700123', tipo: '4' });
  });

  it('remover: resposta real não traz `logado`, e remover o que não está ativo também é sucesso', async () => {
    // Forma conferida na API em 2026-12-11.
    mockPost.mockResolvedValue({
      data: { mensagem: 'Alerta removido com sucesso', sucesso: true },
    });

    await expect(service.remover(700123, 1, BASE)).resolves.toBeUndefined();
    await expect(service.remover(700123, 1, BASE)).resolves.toBeUndefined();
    expect(auth.renovarToken).not.toHaveBeenCalled();
  });

  it('logado:false → renova o token UMA vez e repete com o novo', async () => {
    mockPost
      .mockResolvedValueOnce({ data: { logado: false } })
      .mockResolvedValueOnce({ data: { logado: true, sucesso: true } });

    await service.adicionar(700123, 1, BASE);

    expect(auth.renovarToken).toHaveBeenCalledTimes(1);
    expect(auth.renovarToken).toHaveBeenCalledWith(BASE, 'sessao-1');
    expect(corpoDe(1).token).toBe('sessao-2');
  });

  it('logado:false de novo depois de renovar: erro de autenticação, sem terceiro login', async () => {
    mockPost.mockResolvedValue({ data: { logado: false } });

    await expect(service.adicionar(700123, 1, BASE)).rejects.toMatchObject({
      tipo: 'autenticacao',
      vendor: 'logica',
    });
    expect(auth.renovarToken).toHaveBeenCalledTimes(1);
    expect(mockPost).toHaveBeenCalledTimes(2);
  });

  it('sucesso:false é RECUSA, não sessão vencida: não refaz o login', async () => {
    mockPost.mockResolvedValue({
      data: { logado: true, sucesso: false, mensagem: 'Veículo inválido' },
    });

    const erro = await service
      .adicionar(700123, 1, BASE)
      .catch((e: unknown) => e);

    expect(erro).toBeInstanceOf(IntegrationError);
    expect(erro).toMatchObject({
      tipo: 'recusado',
      transitoria: false,
      detalhes: { mensagem: 'Veículo inválido', veiculoId: 700123, tipo: 1 },
    });
    // A mensagem da Lógica não vai ao app.
    expect((erro as IntegrationError).message).not.toContain(
      'Veículo inválido',
    );
    expect(auth.renovarToken).not.toHaveBeenCalled();
    expect(mockPost).toHaveBeenCalledTimes(1);
  });

  it('erro:true sem logado:false também não derruba a sessão dos outros fluxos', async () => {
    mockPost.mockResolvedValue({ data: { erro: true, mensagem: 'x' } });

    await expect(service.adicionar(700123, 1, BASE)).rejects.toMatchObject({
      tipo: 'recusado',
    });
    expect(auth.renovarToken).not.toHaveBeenCalled();
  });

  it('timeout vira IntegrationError transitória de timeout', async () => {
    mockPost.mockRejectedValue(
      Object.assign(new Error('timeout of 15000ms exceeded'), {
        code: 'ECONNABORTED',
      }),
    );

    await expect(service.remover(700123, 1, BASE)).rejects.toMatchObject({
      tipo: 'timeout',
      transitoria: true,
    });
  });

  it('falha de rede vira IntegrationError de indisponibilidade', async () => {
    mockPost.mockRejectedValue(
      Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
    );

    await expect(service.adicionar(700123, 1, BASE)).rejects.toMatchObject({
      tipo: 'indisponivel',
      transitoria: true,
    });
  });

  it.each(['<html>proxy</html>', null, []])(
    'resposta que não é objeto (%p): resposta inválida',
    async (data) => {
      mockPost.mockResolvedValue({ data });

      await expect(service.adicionar(700123, 1, BASE)).rejects.toMatchObject({
        tipo: 'resposta_invalida',
      });
    },
  );

  it('tiposAtivos: GET com token e veiculoId; só os itens ativos', async () => {
    mockGet.mockResolvedValue({
      data: {
        logado: true,
        quantidadeTotal: 4,
        lista: [
          { id: 1, nome: 'Ignição Ligada', ativo: true, tipo: 1 },
          { id: 2, nome: 'Âncora', ativo: false, tipo: 2 },
          { id: 3, nome: 'Velocidade', ativo: false, tipo: 3 },
          { id: 4, nome: 'Ignição Desligada', ativo: true, tipo: 4 },
        ],
      },
    });

    const ativos = await service.tiposAtivos(700123, BASE);

    expect([...ativos]).toEqual([1, 4]);
    expect(mockGet).toHaveBeenCalledWith(`${URL_BASE}/telemetriaList`, {
      params: { token: 'sessao-1', veiculoId: '700123' },
      timeout: 15_000,
    });
  });

  it('tiposAtivos: logado:false renova e repete; lista ausente é resposta inválida', async () => {
    mockGet
      .mockResolvedValueOnce({ data: { logado: false } })
      .mockResolvedValueOnce({ data: { logado: true, lista: [] } });

    await expect(service.tiposAtivos(700123, BASE)).resolves.toEqual(new Set());
    expect(auth.renovarToken).toHaveBeenCalledTimes(1);

    mockGet.mockResolvedValueOnce({ data: { logado: true } });
    await expect(service.tiposAtivos(700123, BASE)).rejects.toMatchObject({
      tipo: 'resposta_invalida',
    });
  });

  it('veiculoPorChassi: busca na Lógica com a base e o token da base', async () => {
    const veiculo = { id: 700123, placa: 'ABC1D23', marca: 'M', modelo: 'X' };
    trajetos.buscarVeiculoPorChassi.mockResolvedValue(veiculo);

    await expect(service.veiculoPorChassi('9BW123', BASE)).resolves.toBe(
      veiculo,
    );
    expect(trajetos.buscarVeiculoPorChassi).toHaveBeenCalledWith(
      '9BW123',
      BASE,
      'logica-token',
    );
  });

  it('URL da Lógica não configurada: erro de configuração, sem chamada HTTP', async () => {
    delete process.env.LOGICA_API_BASE_URL;

    await expect(service.adicionar(700123, 1, BASE)).rejects.toMatchObject({
      response: { code: 'RASTREAMENTO_NAO_CONFIGURADO' },
    });
    expect(mockPost).not.toHaveBeenCalled();
  });
});
