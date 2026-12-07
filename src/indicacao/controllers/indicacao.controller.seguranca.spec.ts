import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { IndicacaoAdminController } from 'src/indicacao/controllers/indicacao-admin.controller';
import { IndicacaoPublicaController } from 'src/indicacao/controllers/indicacao-publica.controller';
import { IndicacaoController } from 'src/indicacao/controllers/indicacao.controller';
import { IndicacaoRepository } from 'src/indicacao/repositories/indicacao.repository';
import { CodigoDeIndicacaoService } from 'src/indicacao/services/codigo-de-indicacao.service';
import { ConsultarLinkDeIndicacaoService } from 'src/indicacao/services/consultar-link-de-indicacao.service';
import { ListarIndicacoesService } from 'src/indicacao/services/listar-indicacoes.service';
import { RegistrarIndicacaoService } from 'src/indicacao/services/registrar-indicacao.service';
import { IndicacoesEmMemoria } from 'src/indicacao/testing/indicacoes-em-memoria';
import {
  AUTENTICACAO_DE_TESTE,
  bearer,
  clienteHttp,
  prepararSegredoDeTeste,
  tokenDoApp,
  tokenDoPainel,
} from 'src/infra/auth/testing/jwt-de-teste';
import { AllExceptionsFilter } from 'src/infra/filters/all-exceptions.filter';
import { IdempotenciaService } from 'src/infra/idempotencia/idempotencia.service';

/** Sem o header a operação roda direto, como no serviço real. */
const IDEMPOTENCIA_DIRETA = {
  executar: <T>(_pedido: unknown, operacao: () => Promise<T>) => operacao(),
};

/**
 * Segurança das rotas de indicação com os guards REAIS (`JwtAuthGuard`,
 * `JwtStrategy`, `SomenteAssociadoGuard`, `AdminPanelRoleGuard`) e o
 * `ValidationPipe` da aplicação.
 */
describe('Indicação (segurança)', () => {
  let app: INestApplication;
  let banco: IndicacoesEmMemoria;

  const JOSE = { id: 10, cpf: '11122233344' };
  const ANA = { id: 20, cpf: '55566677788' };
  const COD_JOSE = 'JJJJ2222';
  const COD_ANA = 'AAAA3333';
  const MARIA = {
    nome: 'Maria da Silva',
    telefone: '(21) 99999-0000',
    placa: 'abc-1d23',
    email: 'maria@exemplo.com',
  };
  const http = () => clienteHttp(app);

  beforeAll(() => {
    prepararSegredoDeTeste();
  });

  beforeEach(async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    banco = new IndicacoesEmMemoria()
      .comAssociado({
        id: JOSE.id,
        nome: 'JOSÉ CARLOS PEREIRA',
        cpf: JOSE.cpf,
        codigo: COD_JOSE,
      })
      .comAssociado({
        id: ANA.id,
        nome: 'Ana Souza',
        cpf: ANA.cpf,
        codigo: COD_ANA,
      });

    const modulo = await Test.createTestingModule({
      imports: [...AUTENTICACAO_DE_TESTE.imports],
      controllers: [
        IndicacaoController,
        IndicacaoPublicaController,
        IndicacaoAdminController,
      ],
      providers: [
        ...AUTENTICACAO_DE_TESTE.providers,
        { provide: IndicacaoRepository, useValue: banco.comoRepositorio() },
        { provide: IdempotenciaService, useValue: IDEMPOTENCIA_DIRETA },
        CodigoDeIndicacaoService,
        RegistrarIndicacaoService,
        ConsultarLinkDeIndicacaoService,
        ListarIndicacoesService,
      ],
    }).compile();

    app = modulo.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
  });

  afterEach(async () => {
    await app.close();
    jest.restoreAllMocks();
  });

  describe('rotas do app', () => {
    it.each([
      ['post', '/indicacao'],
      ['get', '/indicacao/meu-link'],
    ] as const)('%s %s sem token → 401', async (metodo, rota) => {
      await http()[metodo](rota).expect(401);
    });

    it.each([
      ['post', '/indicacao'],
      ['get', '/indicacao/meu-link'],
    ] as const)('%s %s com token do painel → 403', async (metodo, rota) => {
      await http()
        [metodo](rota)
        .set(bearer(tokenDoPainel({ id: JOSE.id, adminRole: 'INDICACAO' })))
        .send(MARIA)
        .expect(403);
      expect(banco.indicacoes).toHaveLength(0);
    });

    it('o associado indica: 201, e a indicação fica no código dele', async () => {
      const { body } = await http()
        .post('/indicacao')
        .set(bearer(tokenDoApp(JOSE)))
        .send(MARIA)
        .expect(201);

      expect(body).toMatchObject({
        id: 1,
        origem: 'APP',
        telefone: '21999990000',
        placa: 'ABC1D23',
        email: 'maria@exemplo.com',
      });
      expect(banco.indicacoes[0]).toMatchObject({
        indicadorCodigo: COD_JOSE,
        indicadorId: JOSE.id,
        baseOrigin: 'MAIS_PRIME',
      });
    });

    it('campo fora do formulário é descartado (não escolhe quem indicou)', async () => {
      await http()
        .post('/indicacao')
        .set(bearer(tokenDoApp(JOSE)))
        .send({
          ...MARIA,
          indicadorId: ANA.id,
          indicadorCodigo: COD_ANA,
          codigo: COD_ANA,
          origem: 'LINK',
        })
        .expect(201);

      expect(banco.indicacoes[0]).toMatchObject({
        indicadorCodigo: COD_JOSE,
        indicadorId: JOSE.id,
        origem: 'APP',
      });
    });

    it('o mesmo telefone pode ser indicado de novo', async () => {
      const token = bearer(tokenDoApp(JOSE));
      await http().post('/indicacao').set(token).send(MARIA).expect(201);
      await http().post('/indicacao').set(token).send(MARIA).expect(201);
      expect(banco.indicacoes).toHaveLength(2);
    });

    it.each(['nome', 'telefone', 'placa', 'email'] as const)(
      'sem %s → 422 com `code` e `campo`',
      async (campo) => {
        const { [campo]: _fora, ...incompleto } = MARIA;
        const { body } = await http()
          .post('/indicacao')
          .set(bearer(tokenDoApp(JOSE)))
          .send(incompleto)
          .expect(422);

        expect(body).toMatchObject({
          code: `INDICACAO_${campo.toUpperCase()}_INVALIDO`,
          campo,
        });
        expect(banco.indicacoes).toHaveLength(0);
      },
    );

    it('tipo errado no corpo → 400', async () => {
      await http()
        .post('/indicacao')
        .set(bearer(tokenDoApp(JOSE)))
        .send({ ...MARIA, nome: { $ne: '' } })
        .expect(400);
      expect(banco.indicacoes).toHaveLength(0);
    });

    it('meu-link devolve o código do próprio associado, sem o id', async () => {
      const { body } = await http()
        .get('/indicacao/meu-link')
        .set(bearer(tokenDoApp(JOSE)))
        .expect(200);

      expect(body).toEqual({ codigo: COD_JOSE, link: null });
    });
  });

  describe('rotas públicas (página do link)', () => {
    it('mostra só o código e o primeiro nome do dono do link', async () => {
      const { body } = await http()
        .get(`/indicacao/publico/${COD_JOSE}`)
        .expect(200);
      expect(body).toEqual({ codigo: COD_JOSE, nome: 'José' });
    });

    it.each([
      ['código que não existe', 'ZZZZ9999'],
      ['id do associado no lugar do código', '10'],
      ['texto fora do formato', 'abc'],
    ])('%s → 404, igual nas duas rotas', async (_caso, codigo) => {
      const consulta = await http()
        .get(`/indicacao/publico/${codigo}`)
        .expect(404);
      expect(consulta.body.code).toBe('INDICADOR_NAO_ENCONTRADO');

      const envio = await http()
        .post(`/indicacao/publico/${codigo}`)
        .send(MARIA)
        .expect(404);
      expect(envio.body.code).toBe('INDICADOR_NAO_ENCONTRADO');
      expect(banco.indicacoes).toHaveLength(0);
    });

    it('o indicado se cadastra sem token, pelo código', async () => {
      await http()
        .post(`/indicacao/publico/${COD_JOSE.toLowerCase()}`)
        .send(MARIA)
        .expect(201, { registrada: true });

      expect(banco.indicacoes).toHaveLength(1);
      expect(banco.indicacoes[0]).toMatchObject({
        indicadorCodigo: COD_JOSE,
        indicadorId: JOSE.id,
        origem: 'LINK',
      });
    });

    it.each(['nome', 'telefone', 'placa', 'email'] as const)(
      'sem %s → 422 com o campo',
      async (campo) => {
        const { body } = await http()
          .post(`/indicacao/publico/${COD_JOSE}`)
          .send({ ...MARIA, [campo]: '' })
          .expect(422);
        expect(body).toMatchObject({
          code: `INDICACAO_${campo.toUpperCase()}_INVALIDO`,
          campo,
        });
        expect(banco.indicacoes).toHaveLength(0);
      },
    );
  });

  describe('rota do painel', () => {
    beforeEach(async () => {
      await http()
        .post('/indicacao')
        .set(bearer(tokenDoApp(JOSE)))
        .send(MARIA)
        .expect(201);
      await http()
        .post(`/indicacao/publico/${COD_ANA}`)
        .send({
          nome: 'Pedro Lima',
          telefone: '11988887777',
          placa: 'XYZ9876',
          email: 'pedro@exemplo.com',
        })
        .expect(201);
    });

    it('sem token → 401; associado → 403', async () => {
      await http().get('/admin/indicacoes').expect(401);
      await http()
        .get('/admin/indicacoes')
        .set(bearer(tokenDoApp(JOSE)))
        .expect(403);
    });

    it.each([
      'MARKETING',
      'COBRANCA',
      'REVISTORIA',
      'EVENTOS',
      'RESET_PASSWORD',
    ])('perfil %s do painel → 403', async (adminRole) => {
      await http()
        .get('/admin/indicacoes')
        .set(bearer(tokenDoPainel({ id: 3, adminRole })))
        .expect(403);
    });

    it.each(['INDICACAO', 'ADMIN'])(
      'perfil %s vê as indicações, com o código de quem indicou',
      async (adminRole) => {
        const { body } = await http()
          .get('/admin/indicacoes')
          .set(bearer(tokenDoPainel({ id: 3, adminRole })))
          .expect(200);

        expect(body).toMatchObject({ pagina: 1, porPagina: 20, total: 2 });
        expect(body.itens[0]).toEqual(
          expect.objectContaining({
            nome: expect.any(String),
            telefone: expect.any(String),
            placa: expect.any(String),
            email: expect.any(String),
            indicadorCodigo: expect.any(String),
            indicadorNome: expect.any(String),
            origem: expect.any(String),
          }),
        );
        expect(body.itens[0]).not.toHaveProperty('indicadorId');
      },
    );

    it('busca por placa, por nome de quem indicou e pelo código do link', async () => {
      const painel = bearer(tokenDoPainel({ id: 3, adminRole: 'INDICACAO' }));

      const porPlaca = await http()
        .get('/admin/indicacoes?busca=xyz-9876')
        .set(painel)
        .expect(200);
      expect(porPlaca.body.itens.map((i: { nome: string }) => i.nome)).toEqual([
        'Pedro Lima',
      ]);

      const porIndicador = await http()
        .get('/admin/indicacoes?busca=jos%C3%A9%20carlos')
        .set(painel)
        .expect(200);
      expect(porIndicador.body.total).toBe(1);

      const porCodigo = await http()
        .get(`/admin/indicacoes?codigo=${COD_ANA.toLowerCase()}&origem=LINK`)
        .set(painel)
        .expect(200);
      expect(porCodigo.body.itens).toHaveLength(1);
      expect(porCodigo.body.itens[0]).toMatchObject({
        indicadorCodigo: COD_ANA,
        origem: 'LINK',
      });

      const porComeco = await http()
        .get('/admin/indicacoes?codigo=JJJJ')
        .set(painel)
        .expect(200);
      expect(porComeco.body.itens[0]).toMatchObject({
        indicadorCodigo: COD_JOSE,
        nome: 'Maria da Silva',
      });
    });

    it('filtro vazio é ignorado; origem inválida → 400', async () => {
      const painel = bearer(tokenDoPainel({ id: 3, adminRole: 'ADMIN' }));
      const { body } = await http()
        .get('/admin/indicacoes?busca=&codigo=&origem=')
        .set(painel)
        .expect(200);
      expect(body.total).toBe(2);

      await http().get('/admin/indicacoes?origem=SITE').set(painel).expect(400);
    });
  });
});
