import { Logger } from '@nestjs/common';
import { normalizarCodigoDeIndicacao } from 'src/indicacao/domain/indicacao';
import { CodigoDeIndicacaoService } from 'src/indicacao/services/codigo-de-indicacao.service';
import { ConsultarLinkDeIndicacaoService } from 'src/indicacao/services/consultar-link-de-indicacao.service';
import { ListarIndicacoesService } from 'src/indicacao/services/listar-indicacoes.service';
import { RegistrarIndicacaoService } from 'src/indicacao/services/registrar-indicacao.service';
import { IndicacoesEmMemoria } from 'src/indicacao/testing/indicacoes-em-memoria';
import { DomainError, InfraError } from 'src/shared/erros/erros';

const CELULAR = { ip: '200.1.2.3', userAgent: 'okhttp/4.12.0' };
const NAVEGADOR = { ip: '201.9.8.7', userAgent: 'Mozilla/5.0' };
const MARIA = {
  nome: 'Maria da Silva',
  telefone: '(21) 99999-0000',
  placa: 'abc-1d23',
  email: 'Maria@Exemplo.com',
};
const COD_JOSE = 'JJJJ2222';
const COD_ANA = 'AAAA3333';

async function erroDe(promessa: Promise<unknown>): Promise<DomainError> {
  try {
    await promessa;
  } catch (erro) {
    return erro as DomainError;
  }
  throw new Error('era esperado um erro');
}

describe('Indicação — casos de uso', () => {
  let banco: IndicacoesEmMemoria;
  let codigos: CodigoDeIndicacaoService;
  let registrar: RegistrarIndicacaoService;
  let link: ConsultarLinkDeIndicacaoService;
  let listar: ListarIndicacoesService;
  const urlOriginal = process.env.INDICACAO_PAGINA_URL;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    banco = new IndicacoesEmMemoria()
      .comAssociado({
        id: 10,
        nome: 'JOSÉ CARLOS PEREIRA',
        cpf: '11122233344',
        codigo: COD_JOSE,
      })
      .comAssociado({
        id: 20,
        nome: 'Ana Souza',
        cpf: '55566677788',
        codigo: COD_ANA,
      })
      .comAssociado({
        id: 30,
        nome: 'Inativo',
        ativo: false,
        codigo: 'NNNN4444',
      })
      .comAssociado({
        id: 40,
        nome: 'Sem Base',
        baseOrigin: null,
        codigo: 'BBBB5555',
      })
      .comAssociado({ id: 50, nome: 'Novo Associado' });
    codigos = new CodigoDeIndicacaoService(banco.comoRepositorio());
    registrar = new RegistrarIndicacaoService(banco.comoRepositorio(), codigos);
    link = new ConsultarLinkDeIndicacaoService(codigos, registrar);
    listar = new ListarIndicacoesService(banco.comoRepositorio());
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (urlOriginal === undefined) delete process.env.INDICACAO_PAGINA_URL;
    else process.env.INDICACAO_PAGINA_URL = urlOriginal;
  });

  describe('código de indicação do associado', () => {
    it('nasce no primeiro pedido e não muda mais', async () => {
      const primeiro = await codigos.doAssociado(50);

      expect(normalizarCodigoDeIndicacao(primeiro)).toBe(primeiro);
      await expect(codigos.doAssociado(50)).resolves.toBe(primeiro);
      expect(banco.codigos.get(50)).toBe(primeiro);
    });

    it('não é o id nem derivado dele', async () => {
      const codigo = await codigos.doAssociado(50);
      expect(codigo).not.toContain('50');
      expect(codigo).not.toMatch(/^\d+$/);
    });

    it('cada associado recebe um código diferente', async () => {
      const gerados = new Set<string>();
      for (let id = 100; id < 160; id++) {
        banco.comAssociado({ id });
        gerados.add(await codigos.doAssociado(id));
      }
      expect(gerados.size).toBe(60);
    });

    it('sorteio que cai em código de outro associado é refeito', async () => {
      // 'J' = posição 16 do alfabeto, '2' = 0: os 8 primeiros sorteios
      // montam o código do José; os 8 seguintes, 'CCCC6666'.
      const sorteios = [16, 16, 16, 16, 0, 0, 0, 0, 10, 10, 10, 10, 4, 4, 4, 4];
      let i = 0;
      codigos.sortear = () => sorteios[i++];

      await expect(codigos.doAssociado(50)).resolves.toBe('CCCC6666');
      expect(banco.codigos.get(10)).toBe(COD_JOSE);
    });

    it('se todo sorteio colide, falha com erro de infraestrutura (503)', async () => {
      codigos.sortear = () => 16; // sempre 'JJJJJJJJ'
      banco.comAssociado({ id: 60, codigo: 'JJJJJJJJ' });

      await expect(codigos.doAssociado(50)).rejects.toBeInstanceOf(InfraError);
      expect(banco.codigos.has(50)).toBe(false);
    });

    it('dois pedidos simultâneos do mesmo associado ficam com o mesmo código', async () => {
      const [a, b] = await Promise.all([
        codigos.doAssociado(50),
        codigos.doAssociado(50),
      ]);
      expect(a).toBe(b);
    });
  });

  describe('pelo app', () => {
    const jose = { userId: 10, baseOrigin: 'MAIS_PRIME' };

    it('grava os dados normalizados, com o código e o retrato de quem indicou', async () => {
      const resposta = await registrar.peloApp(jose, MARIA, CELULAR);

      expect(resposta).toMatchObject({
        id: 1,
        origem: 'APP',
        nome: 'Maria da Silva',
        telefone: '21999990000',
        placa: 'ABC1D23',
        email: 'maria@exemplo.com',
      });
      expect(resposta).not.toHaveProperty('indicadorId');
      expect(banco.indicacoes[0]).toMatchObject({
        indicadorCodigo: COD_JOSE,
        indicadorId: 10,
        indicadorNome: 'JOSÉ CARLOS PEREIRA',
        indicadorCpf: '11122233344',
        baseOrigin: 'MAIS_PRIME',
        origem: 'APP',
        ipAddress: '200.1.2.3',
        userAgent: 'okhttp/4.12.0',
      });
    });

    it('associado que ainda não tinha código ganha um ao indicar', async () => {
      await registrar.peloApp(
        { userId: 50, baseOrigin: 'MAIS_PRIME' },
        MARIA,
        CELULAR,
      );

      const codigo = banco.codigos.get(50);
      expect(codigo).toBeDefined();
      expect(banco.indicacoes[0].indicadorCodigo).toBe(codigo);
    });

    it('a mesma pessoa pode ser indicada de novo pelo mesmo associado', async () => {
      await registrar.peloApp(jose, MARIA, CELULAR);
      await registrar.peloApp(jose, MARIA, CELULAR);

      expect(banco.indicacoes).toHaveLength(2);
      expect(banco.indicacoes.map((i) => i.telefone)).toEqual([
        '21999990000',
        '21999990000',
      ]);
    });

    it.each([
      ['nome', 'INDICACAO_NOME_INVALIDO'],
      ['telefone', 'INDICACAO_TELEFONE_INVALIDO'],
      ['placa', 'INDICACAO_PLACA_INVALIDO'],
      ['email', 'INDICACAO_EMAIL_INVALIDO'],
    ] as const)(
      'sem %s → 422 com o campo, e nada é gravado',
      async (campo, codigo) => {
        const erro = await erroDe(
          registrar.peloApp(jose, { ...MARIA, [campo]: '' }, CELULAR),
        );
        expect(erro.code).toBe(codigo);
        expect(erro.status).toBe(422);
        expect(erro.detalhes).toEqual({ campo });
        expect(banco.indicacoes).toHaveLength(0);
      },
    );

    it('sem base válida no token não há operação', async () => {
      const erro = await erroDe(
        registrar.peloApp({ userId: 10, baseOrigin: 'OUTRA' }, MARIA, CELULAR),
      );
      expect(erro.code).toBe('BASE_NAO_RESOLVIDA');
      expect(banco.indicacoes).toHaveLength(0);
    });
  });

  describe('pelo link', () => {
    it('grava com a base de quem indicou, o código e origem LINK', async () => {
      banco.comAssociado({
        id: 70,
        baseOrigin: 'MAIS_PRIME_RS',
        codigo: 'RSRS7777',
      });

      await expect(
        registrar.peloLink('rsrs7777', MARIA, NAVEGADOR),
      ).resolves.toEqual({ registrada: true });
      expect(banco.indicacoes[0]).toMatchObject({
        indicadorCodigo: 'RSRS7777',
        indicadorId: 70,
        baseOrigin: 'MAIS_PRIME_RS',
        origem: 'LINK',
        telefone: '21999990000',
        ipAddress: '201.9.8.7',
      });
    });

    it('cada envio vira uma indicação', async () => {
      await registrar.peloLink(COD_JOSE, MARIA, NAVEGADOR);
      await registrar.peloLink(COD_JOSE, MARIA, NAVEGADOR);
      expect(banco.indicacoes).toHaveLength(2);
    });

    it.each([
      ['inexistente', 'ZZZZ9999'],
      ['fora do formato', 'abc'],
      ['que é o id do associado', '10'],
      ['de conta inativa', 'NNNN4444'],
      ['vazio', ''],
    ])(
      'código %s → o mesmo 404 INDICADOR_NAO_ENCONTRADO',
      async (_caso, codigo) => {
        const erro = await erroDe(registrar.peloLink(codigo, MARIA, NAVEGADOR));
        expect(erro.code).toBe('INDICADOR_NAO_ENCONTRADO');
        expect(erro.status).toBe(404);
        expect(erro.message).toBe('Link de indicação inválido ou expirado.');
        expect(banco.indicacoes).toHaveLength(0);
      },
    );

    it('dado inválido → 422 com o campo', async () => {
      const erro = await erroDe(
        registrar.peloLink(COD_JOSE, { ...MARIA, email: '' }, NAVEGADOR),
      );
      expect(erro.code).toBe('INDICACAO_EMAIL_INVALIDO');
      expect(banco.indicacoes).toHaveLength(0);
    });

    it('associado sem base no cadastro → 422 BASE_NAO_RESOLVIDA', async () => {
      const erro = await erroDe(
        registrar.peloLink('BBBB5555', MARIA, NAVEGADOR),
      );
      expect(erro.code).toBe('BASE_NAO_RESOLVIDA');
      expect(banco.indicacoes).toHaveLength(0);
    });
  });

  describe('link de indicação', () => {
    it('com a página configurada: código e link com o código', async () => {
      process.env.INDICACAO_PAGINA_URL = 'https://indique.exemplo.com.br';

      await expect(link.meuLink(10)).resolves.toEqual({
        codigo: COD_JOSE,
        link: `https://indique.exemplo.com.br/?codigo=${COD_JOSE}`,
      });
    });

    it('o link não leva o id do associado', async () => {
      process.env.INDICACAO_PAGINA_URL = 'https://indique.exemplo.com.br';
      const resposta = await link.meuLink(50);

      expect(resposta).not.toHaveProperty('indicadorId');
      expect(resposta.link).toBe(
        `https://indique.exemplo.com.br/?codigo=${resposta.codigo}`,
      );
      expect(resposta.link).not.toMatch(/[?&]id=/);
    });

    it('sem a página configurada: link nulo, o código responde', async () => {
      delete process.env.INDICACAO_PAGINA_URL;
      await expect(link.meuLink(20)).resolves.toEqual({
        codigo: COD_ANA,
        link: null,
      });
    });

    it('a página pública só recebe o código e o primeiro nome', async () => {
      await expect(link.indicadorPublico('jjjj2222')).resolves.toEqual({
        codigo: COD_JOSE,
        nome: 'José',
      });
    });

    it('código inexistente, de conta inativa ou id no lugar do código → 404', async () => {
      expect((await erroDe(link.indicadorPublico('ZZZZ9999'))).status).toBe(
        404,
      );
      expect((await erroDe(link.indicadorPublico('NNNN4444'))).code).toBe(
        'INDICADOR_NAO_ENCONTRADO',
      );
      expect((await erroDe(link.indicadorPublico('10'))).status).toBe(404);
    });
  });

  describe('lista do painel', () => {
    beforeEach(async () => {
      await registrar.peloApp(
        { userId: 10, baseOrigin: 'MAIS_PRIME' },
        MARIA,
        CELULAR,
      );
      await registrar.peloLink(
        COD_JOSE,
        {
          nome: 'Pedro Álvares',
          telefone: '11988887777',
          placa: 'XYZ9876',
          email: 'pedro@exemplo.com',
        },
        NAVEGADOR,
      );
      await registrar.peloLink(
        COD_ANA,
        {
          nome: 'Carla Dias',
          telefone: '5133334444',
          placa: 'QWE4R56',
          email: 'carla@exemplo.com',
        },
        NAVEGADOR,
      );
    });

    const nomes = (r: { itens: { nome: string }[] }) =>
      r.itens.map((i) => i.nome).sort();

    it('sem filtro: tudo, paginado, com o código e sem id, IP ou User-Agent', async () => {
      const resposta = await listar.listar({});

      expect(resposta).toMatchObject({ pagina: 1, porPagina: 20, total: 3 });
      expect(resposta.itens[0]).toHaveProperty('indicadorCodigo');
      expect(resposta.itens[0]).not.toHaveProperty('indicadorId');
      expect(resposta.itens[0]).not.toHaveProperty('ipAddress');
      expect(resposta.itens[0]).not.toHaveProperty('userAgent');
    });

    it('busca pelo nome do indicado, sem acento e sem maiúsculas', async () => {
      expect(nomes(await listar.listar({ busca: 'alvares' }))).toEqual([
        'Pedro Álvares',
      ]);
    });

    it('busca pelo nome de quem indicou', async () => {
      expect(nomes(await listar.listar({ busca: 'jose carlos' }))).toEqual([
        'Maria da Silva',
        'Pedro Álvares',
      ]);
    });

    it('busca pela placa, com hífen ou só um trecho', async () => {
      expect(nomes(await listar.listar({ busca: 'xyz-9876' }))).toEqual([
        'Pedro Álvares',
      ]);
      expect(nomes(await listar.listar({ busca: 'abc1' }))).toEqual([
        'Maria da Silva',
      ]);
    });

    it('busca pelo telefone, pelo CPF e pelo código de quem indicou', async () => {
      expect(nomes(await listar.listar({ busca: '(51) 3333-4444' }))).toEqual([
        'Carla Dias',
      ]);
      expect(nomes(await listar.listar({ busca: '555.666.777-88' }))).toEqual([
        'Carla Dias',
      ]);
      expect(nomes(await listar.listar({ busca: 'aaaa3333' }))).toEqual([
        'Carla Dias',
      ]);
    });

    it('filtra pelo código de indicação (inteiro ou o começo) e pela origem', async () => {
      expect((await listar.listar({ codigo: COD_JOSE })).total).toBe(2);
      expect((await listar.listar({ codigo: 'jjjj' })).total).toBe(2);
      expect(
        nomes(await listar.listar({ codigo: COD_JOSE, origem: 'LINK' })),
      ).toEqual(['Pedro Álvares']);
      expect((await listar.listar({ origem: 'APP' })).total).toBe(1);
      expect((await listar.listar({ codigo: 'ZZZZ' })).total).toBe(0);
    });

    it('origem inválida é ignorada; paginação respeita o total', async () => {
      expect((await listar.listar({ origem: 'x' })).total).toBe(3);

      const pagina2 = await listar.listar({ pagina: '2', porPagina: '2' });
      expect(pagina2).toMatchObject({ pagina: 2, porPagina: 2, total: 3 });
      expect(pagina2.itens).toHaveLength(1);
    });
  });
});
