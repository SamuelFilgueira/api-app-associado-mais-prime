import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { SessoesAdminController } from 'src/auth/controllers/sessoes-admin.controller';
import { SessoesController } from 'src/auth/controllers/sessoes.controller';
import { SessaoLoginRepository } from 'src/auth/repositories/sessao-login.repository';
import { AbrirSessaoService } from 'src/auth/services/sessoes/abrir-sessao.service';
import { ConsultarAcessosService } from 'src/auth/services/sessoes/consultar-acessos.service';
import { EncerrarSessaoService } from 'src/auth/services/sessoes/encerrar-sessao.service';
import { VerificarSessaoService } from 'src/auth/services/sessoes/verificar-sessao.service';
import { SessoesEmMemoria } from 'src/auth/testing/sessoes-em-memoria';
import {
  AUTENTICACAO_DE_TESTE,
  bearer,
  clienteHttp,
  prepararSegredoDeTeste,
  tokenDoApp,
  tokenDoPainel,
} from 'src/infra/auth/testing/jwt-de-teste';
import { CacheService } from 'src/infra/cache/cache.service';
import { AllExceptionsFilter } from 'src/infra/filters/all-exceptions.filter';
import { RedisEmMemoria } from 'src/infra/redis/testing/redis-em-memoria';

/**
 * Segurança das rotas de sessão/acessos com os guards REAIS (`JwtAuthGuard`,
 * `JwtStrategy`, `SomenteAssociadoGuard`, `AdminPanelRoleGuard`) e a
 * verificação de sessão real (token com `sid` encerrado é recusado).
 */
describe('Sessões de login (segurança)', () => {
  let app: INestApplication;
  let banco: SessoesEmMemoria;
  let abrir: AbrirSessaoService;

  const DONO = { id: 10, cpf: '11122233344' };
  const OUTRO = { id: 20, cpf: '55566677788' };
  const http = () => clienteHttp(app);

  beforeAll(() => {
    prepararSegredoDeTeste();
  });

  beforeEach(async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    banco = new SessoesEmMemoria();
    const cache = new CacheService(new RedisEmMemoria().comoRedis());
    abrir = new AbrirSessaoService(banco.comoRepositorio(), cache);

    const modulo = await Test.createTestingModule({
      imports: [...AUTENTICACAO_DE_TESTE.imports],
      controllers: [SessoesController, SessoesAdminController],
      providers: [
        ...AUTENTICACAO_DE_TESTE.providers,
        { provide: SessaoLoginRepository, useValue: banco.comoRepositorio() },
        { provide: CacheService, useValue: cache },
        // Verificação de sessão REAL (sobrescreve a do apoio de teste).
        VerificarSessaoService,
        ConsultarAcessosService,
        EncerrarSessaoService,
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

  async function loginDe(
    usuario: { id: number; cpf: string },
    aparelho: string,
  ) {
    const sid = await abrir.abrir({
      userId: usuario.id,
      baseOrigin: 'MAIS_PRIME',
      origem: 'LOGIN',
      contexto: {
        ip: '200.1.2.3',
        userAgent: 'okhttp/4.12.0',
        dispositivo: { id: aparelho, modelo: `Modelo ${aparelho}` },
      },
    });
    return { sid, token: tokenDoApp({ ...usuario, sessaoId: sid }) };
  }

  describe('rotas do app', () => {
    it.each([
      ['get', '/auth/sessoes'],
      ['get', '/auth/acessos'],
      ['post', '/auth/logout'],
      ['post', '/auth/sessoes/encerrar-outras'],
      ['delete', '/auth/sessoes/00000000-0000-4000-8000-000000000000'],
    ] as const)('%s %s sem token → 401', async (metodo, rota) => {
      await http()[metodo](rota).expect(401);
    });

    it.each([
      ['get', '/auth/sessoes'],
      ['get', '/auth/acessos'],
      ['post', '/auth/logout'],
    ] as const)('%s %s com token do painel → 403', async (metodo, rota) => {
      await http()
        [metodo](rota)
        .set(bearer(tokenDoPainel({ id: DONO.id, adminRole: 'ADMIN' })))
        .expect(403);
    });

    it('o associado vê só os próprios logins, com o atual marcado', async () => {
      const celular = await loginDe(DONO, 'celular');
      await loginDe(DONO, 'tablet');
      await loginDe(OUTRO, 'outro');

      const { body } = await http()
        .get('/auth/sessoes')
        .set(bearer(celular.token))
        .expect(200);

      expect(body.total).toBe(2);
      expect(
        body.sessoes
          .map((s: { dispositivoId: string }) => s.dispositivoId)
          .sort(),
      ).toEqual(['celular', 'tablet']);
      expect(
        body.sessoes.find((s: { id: string }) => s.id === celular.sid).atual,
      ).toBe(true);
    });

    it('token antigo (sem `sid`) continua funcionando nas rotas', async () => {
      await loginDe(DONO, 'celular');
      const antigo = tokenDoApp(DONO);

      const { body } = await http()
        .get('/auth/sessoes')
        .set(bearer(antigo))
        .expect(200);
      expect(body.total).toBe(1);
      expect(body.sessoes[0].atual).toBe(false);

      await http()
        .post('/auth/logout')
        .set(bearer(antigo))
        .expect(200, { encerrada: false });
    });

    it('não encerra sessão de outro associado (404) e a sessão segue ativa', async () => {
      const meu = await loginDe(DONO, 'celular');
      const dele = await loginDe(OUTRO, 'outro');

      const { body } = await http()
        .delete(`/auth/sessoes/${dele.sid}`)
        .set(bearer(meu.token))
        .expect(404);
      expect(body.code).toBe('SESSAO_NAO_ENCONTRADA');

      await http().get('/auth/sessoes').set(bearer(dele.token)).expect(200);
    });

    it('id que não é UUID → 400', async () => {
      const meu = await loginDe(DONO, 'celular');
      await http()
        .delete('/auth/sessoes/abc')
        .set(bearer(meu.token))
        .expect(400);
    });

    it('logout: o mesmo token passa a ser recusado (401)', async () => {
      const meu = await loginDe(DONO, 'celular');
      await http().get('/auth/sessoes').set(bearer(meu.token)).expect(200);

      await http()
        .post('/auth/logout')
        .set(bearer(meu.token))
        .expect(200, { encerrada: true });

      const { body } = await http()
        .get('/auth/sessoes')
        .set(bearer(meu.token))
        .expect(401);
      expect(body.message).toBe(
        'Sua sessão foi encerrada. Faça login novamente.',
      );
    });

    it('encerrar outro aparelho derruba o token daquele aparelho', async () => {
      const celular = await loginDe(DONO, 'celular');
      const tablet = await loginDe(DONO, 'tablet');

      await http()
        .delete(`/auth/sessoes/${tablet.sid}`)
        .set(bearer(celular.token))
        .expect(200, { encerradas: 1 });

      await http().get('/auth/sessoes').set(bearer(tablet.token)).expect(401);
      await http().get('/auth/sessoes').set(bearer(celular.token)).expect(200);
    });

    it('"encerrar outras" mantém o aparelho que pediu', async () => {
      const celular = await loginDe(DONO, 'celular');
      const tablet = await loginDe(DONO, 'tablet');

      await http()
        .post('/auth/sessoes/encerrar-outras')
        .set(bearer(celular.token))
        .expect(200, { encerradas: 1 });

      await http().get('/auth/acessos').set(bearer(tablet.token)).expect(401);
      const { body } = await http()
        .get('/auth/acessos?porPagina=10')
        .set(bearer(celular.token))
        .expect(200);
      expect(body).toMatchObject({ pagina: 1, porPagina: 10, total: 3 });
      expect(body.itens[0]).toMatchObject({
        tipo: 'SESSAO_ENCERRADA',
        motivo: 'ENCERRADA_PELO_ASSOCIADO',
        sessaoId: tablet.sid,
      });
    });

    it('token com `sid` de outro usuário é recusado (401)', async () => {
      const dele = await loginDe(OUTRO, 'outro');
      const forjado = tokenDoApp({ ...DONO, sessaoId: dele.sid });
      await http().get('/auth/sessoes').set(bearer(forjado)).expect(401);
    });
  });

  describe('rotas do painel', () => {
    const rota = (userId: number) => `/admin/associados/${userId}`;

    it('sem token → 401; associado → 403; perfil MARKETING → 403', async () => {
      const meu = await loginDe(DONO, 'celular');
      await http()
        .get(`${rota(DONO.id)}/sessoes`)
        .expect(401);
      await http()
        .get(`${rota(DONO.id)}/sessoes`)
        .set(bearer(meu.token))
        .expect(403);
      await http()
        .get(`${rota(DONO.id)}/acessos`)
        .set(bearer(tokenDoPainel({ id: 3, adminRole: 'MARKETING' })))
        .expect(403);
    });

    it('ADMIN do painel vê os logins e o histórico e encerra todos', async () => {
      const celular = await loginDe(DONO, 'celular');
      await loginDe(DONO, 'tablet');
      const painel = bearer(tokenDoPainel({ id: 3, adminRole: 'ADMIN' }));

      const { body: sessoes } = await http()
        .get(`${rota(DONO.id)}/sessoes`)
        .set(painel)
        .expect(200);
      expect(sessoes.total).toBe(2);
      expect(sessoes.sessoes[0]).toMatchObject({
        ipCriacao: '200.1.2.3',
        plataforma: 'ANDROID',
        atual: false,
      });

      await http()
        .post(`${rota(DONO.id)}/sessoes/encerrar-todas`)
        .set(painel)
        .expect(200, { encerradas: 2 });

      await http().get('/auth/sessoes').set(bearer(celular.token)).expect(401);

      const { body: acessos } = await http()
        .get(`${rota(DONO.id)}/acessos`)
        .set(painel)
        .expect(200);
      expect(acessos.total).toBe(4);
      expect(acessos.itens[0]).toMatchObject({
        tipo: 'SESSAO_ENCERRADA',
        ator: 'painel:3',
      });
    });

    it('encerrar uma sessão que não é do associado informado → 404', async () => {
      const dele = await loginDe(OUTRO, 'outro');
      await http()
        .delete(`${rota(DONO.id)}/sessoes/${dele.sid}`)
        .set(bearer(tokenDoPainel({ id: 3, adminRole: 'ADMIN' })))
        .expect(404);
    });
  });
});
