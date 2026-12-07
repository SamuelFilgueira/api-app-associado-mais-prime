import { Logger } from '@nestjs/common';
import { resetTenantConfigCache } from 'src/config/tenant.config';
import { PrismaService } from 'src/database/prisma.service';
import { normalizarCodigoDeIndicacao } from 'src/indicacao/domain/indicacao';
import { IndicacaoRepository } from 'src/indicacao/repositories/indicacao.repository';
import { CodigoDeIndicacaoService } from 'src/indicacao/services/codigo-de-indicacao.service';
import { ConsultarLinkDeIndicacaoService } from 'src/indicacao/services/consultar-link-de-indicacao.service';
import { ListarIndicacoesService } from 'src/indicacao/services/listar-indicacoes.service';
import { RegistrarIndicacaoService } from 'src/indicacao/services/registrar-indicacao.service';
import { TEST_DATABASE_URL, describeComBanco } from './ambiente';

const MARCA = `it-indicacao-${process.pid}`;
const NAVEGADOR = { ip: '201.9.8.7', userAgent: 'Mozilla/5.0' };
const CELULAR = { ip: '200.1.2.3', userAgent: 'okhttp/4.12.0' };
const MARIA = {
  nome: ' Maria  da Silva ',
  telefone: '(21) 99999-0000',
  placa: 'abc-1d23',
  email: 'Maria@Exemplo.com',
};

/**
 * Indicações contra o MariaDB real: os índices únicos do código de
 * indicação sob concorrência, as colunas da migration e a busca do painel
 * com a collation de verdade (sem acento, sem maiúsculas).
 */
describeComBanco('Banco real — indicações', () => {
  let prisma: PrismaService;
  let repositorio: IndicacaoRepository;
  let codigos: CodigoDeIndicacaoService;
  let registrar: RegistrarIndicacaoService;
  let link: ConsultarLinkDeIndicacaoService;
  let listar: ListarIndicacoesService;
  let jose: number;
  let ana: number;
  let novo: number;
  const cpf = (sufixo: number) =>
    `7${String(process.pid).padStart(9, '0')}${sufixo}`.slice(0, 11);
  const basesOriginais = process.env.TENANT_BASES;
  const todos = () => [jose, ana, novo];

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    // Bases fixas para o teste: o Prisma Client recarrega o `.env` da máquina
    // ao ser instanciado, e o tenant local pode ser outro.
    process.env.TENANT_BASES = 'MAIS_PRIME:,MAIS_PRIME_RS:_RS';
    resetTenantConfigCache();
    prisma = new PrismaService();
    await prisma.$connect();

    repositorio = new IndicacaoRepository(prisma);
    codigos = new CodigoDeIndicacaoService(repositorio);
    registrar = new RegistrarIndicacaoService(repositorio, codigos);
    link = new ConsultarLinkDeIndicacaoService(codigos, registrar);
    listar = new ListarIndicacoesService(repositorio);

    const criar = (nome: string, sufixo: number) =>
      prisma.user.create({
        data: {
          name: `${nome} ${MARCA}`,
          cpf: cpf(sufixo),
          email: `${MARCA}-${sufixo}@teste.local`,
          passwordHash: 'x',
          baseOrigin: 'MAIS_PRIME',
        },
      });
    jose = (await criar('José Conceição', 1)).id;
    ana = (await criar('Ana Souza', 2)).id;
    novo = (await criar('Novo Associado', 3)).id;
  });

  const limpar = async () => {
    await prisma.indicacao.deleteMany({
      where: { indicadorId: { in: todos() } },
    });
    await prisma.codigoDeIndicacao.deleteMany({
      where: { userId: { in: todos() } },
    });
  };

  afterEach(limpar);

  afterAll(async () => {
    await limpar();
    await prisma.user.deleteMany({ where: { id: { in: todos() } } });
    await prisma.$disconnect();
    if (basesOriginais === undefined) delete process.env.TENANT_BASES;
    else process.env.TENANT_BASES = basesOriginais;
    resetTenantConfigCache();
    jest.restoreAllMocks();
  });

  describe('código de indicação', () => {
    it('é criado uma vez e fica gravado', async () => {
      const codigo = await codigos.doAssociado(jose);

      expect(normalizarCodigoDeIndicacao(codigo)).toBe(codigo);
      await expect(codigos.doAssociado(jose)).resolves.toBe(codigo);
      await expect(
        prisma.codigoDeIndicacao.findUniqueOrThrow({ where: { userId: jose } }),
      ).resolves.toMatchObject({ codigo });
    });

    it('vinte pedidos simultâneos do mesmo associado ficam com UM código', async () => {
      const recebidos = await Promise.all(
        Array.from({ length: 20 }, () => codigos.doAssociado(novo)),
      );

      expect(new Set(recebidos).size).toBe(1);
      await expect(
        prisma.codigoDeIndicacao.count({ where: { userId: novo } }),
      ).resolves.toBe(1);
    });

    it('código já usado por outro associado nunca é entregue a um segundo', async () => {
      const deJose = await codigos.doAssociado(jose);

      // O índice único recusa o código repetido: quem chamou sorteia outro.
      await expect(repositorio.reservarCodigo(ana, deJose)).resolves.toBeNull();
      await expect(
        repositorio.reservarCodigo(ana, deJose.toLowerCase()),
      ).resolves.toBeNull();

      const deAna = await codigos.doAssociado(ana);
      expect(deAna).not.toBe(deJose);
      await expect(
        repositorio.indicadorPorCodigo(deJose),
      ).resolves.toMatchObject({ id: jose });
    });
  });

  it('pelo link: grava todas as colunas, com o código e o retrato de quem indicou', async () => {
    const codigo = await codigos.doAssociado(jose);
    await registrar.peloLink(codigo.toLowerCase(), MARIA, NAVEGADOR);

    const linha = await prisma.indicacao.findFirstOrThrow({
      where: { indicadorId: jose },
    });
    expect(linha).toMatchObject({
      indicadorCodigo: codigo,
      indicadorNome: `José Conceição ${MARCA}`,
      indicadorCpf: cpf(1),
      baseOrigin: 'MAIS_PRIME',
      origem: 'LINK',
      nome: 'Maria da Silva',
      telefone: '21999990000',
      placa: 'ABC1D23',
      email: 'maria@exemplo.com',
      ipAddress: '201.9.8.7',
      userAgent: 'Mozilla/5.0',
    });
    expect(linha.criadoEm).toBeInstanceOf(Date);
  });

  it('pelo app: quem ainda não tinha código ganha um, e ele vai na indicação', async () => {
    await registrar.peloApp(
      { userId: novo, baseOrigin: 'MAIS_PRIME' },
      MARIA,
      CELULAR,
    );

    const { codigo } = await link.meuLink(novo);
    await expect(
      prisma.indicacao.findFirstOrThrow({ where: { indicadorId: novo } }),
    ).resolves.toMatchObject({ indicadorCodigo: codigo, origem: 'APP' });
  });

  it('o mesmo telefone pode ser indicado mais de uma vez pelo mesmo associado', async () => {
    const codigo = await codigos.doAssociado(jose);
    await registrar.peloLink(codigo, MARIA, NAVEGADOR);
    await registrar.peloLink(codigo, MARIA, NAVEGADOR);
    await registrar.peloApp(
      { userId: jose, baseOrigin: 'MAIS_PRIME' },
      MARIA,
      CELULAR,
    );

    await expect(
      prisma.indicacao.count({
        where: { indicadorId: jose, telefone: '21999990000' },
      }),
    ).resolves.toBe(3);
  });

  it('código que não existe não grava nada', async () => {
    await expect(
      registrar.peloLink('ZZZZ9999', MARIA, NAVEGADOR),
    ).rejects.toMatchObject({ code: 'INDICADOR_NAO_ENCONTRADO', status: 404 });
    await expect(
      registrar.peloLink(String(jose), MARIA, NAVEGADOR),
    ).rejects.toMatchObject({ code: 'INDICADOR_NAO_ENCONTRADO' });
    await expect(
      prisma.indicacao.count({ where: { indicadorId: { in: todos() } } }),
    ).resolves.toBe(0);
  });

  it('busca do painel: nome sem acento, placa, telefone, CPF e código de quem indicou', async () => {
    const codJose = await codigos.doAssociado(jose);
    const codAna = await codigos.doAssociado(ana);
    await registrar.peloApp(
      { userId: jose, baseOrigin: 'MAIS_PRIME' },
      {
        nome: 'Antônio Gonçalves',
        telefone: '21977776666',
        placa: 'RIO2A18',
        email: 'antonio@exemplo.com',
      },
      CELULAR,
    );
    await registrar.peloLink(
      codAna,
      {
        nome: 'Beatriz Nunes',
        telefone: '1133334444',
        placa: 'XYZ9876',
        email: 'beatriz@exemplo.com',
      },
      NAVEGADOR,
    );

    const doTeste = new Set([codJose, codAna]);
    const nomes = async (filtro: Record<string, string>) =>
      (await listar.listar({ ...filtro, porPagina: '100' })).itens
        .filter((i) => doTeste.has(i.indicadorCodigo))
        .map((i) => i.nome)
        .sort();

    await expect(nomes({ busca: 'antonio goncalves' })).resolves.toEqual([
      'Antônio Gonçalves',
    ]);
    await expect(nomes({ busca: `jose conceicao ${MARCA}` })).resolves.toEqual([
      'Antônio Gonçalves',
    ]);
    await expect(nomes({ busca: 'rio-2a18' })).resolves.toEqual([
      'Antônio Gonçalves',
    ]);
    await expect(nomes({ busca: '(11) 3333-4444' })).resolves.toEqual([
      'Beatriz Nunes',
    ]);
    await expect(nomes({ busca: cpf(2) })).resolves.toEqual(['Beatriz Nunes']);
    await expect(nomes({ busca: codAna.toLowerCase() })).resolves.toEqual([
      'Beatriz Nunes',
    ]);
    await expect(nomes({ codigo: codAna })).resolves.toEqual(['Beatriz Nunes']);
    await expect(nomes({ codigo: codJose.slice(0, 6) })).resolves.toEqual([
      'Antônio Gonçalves',
    ]);
    await expect(nomes({ codigo: codJose, origem: 'LINK' })).resolves.toEqual(
      [],
    );
  });

  it('a lista vem da mais recente para a mais antiga, sem o id de quem indicou', async () => {
    const codigo = await codigos.doAssociado(jose);
    await registrar.peloLink(
      codigo,
      { ...MARIA, nome: 'Primeira', telefone: '21911110000' },
      NAVEGADOR,
    );
    await new Promise((resolve) => setTimeout(resolve, 15));
    await registrar.peloLink(
      codigo,
      { ...MARIA, nome: 'Segunda', telefone: '21922220000' },
      NAVEGADOR,
    );

    const { itens, total } = await listar.listar({ codigo });
    expect(total).toBe(2);
    expect(itens.map((i) => i.nome)).toEqual(['Segunda', 'Primeira']);
    expect(itens[0]).not.toHaveProperty('indicadorId');
  });
});
