import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AssociadoController } from 'src/associado/controllers/associado.controller';
import { AssociadoService } from 'src/associado/services/associado.service';
import { SessaoLoginRepository } from 'src/auth/repositories/sessao-login.repository';
import { AuthService } from 'src/auth/services/auth.service';
import { AbrirSessaoService } from 'src/auth/services/sessoes/abrir-sessao.service';
import { EncerrarSessaoService } from 'src/auth/services/sessoes/encerrar-sessao.service';
import { VerificarSessaoService } from 'src/auth/services/sessoes/verificar-sessao.service';
import { SessoesEmMemoria } from 'src/auth/testing/sessoes-em-memoria';
import { PrismaService } from 'src/database/prisma.service';
import { SgaAuthService } from 'src/integrations/hinova/sga-auth.service';
import { PosseContaService } from 'src/infra/auth/posse-conta.service';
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
import { LimitadorService } from 'src/infra/rate-limit/limitador.service';
import { RedisEmMemoria } from 'src/infra/redis/testing/redis-em-memoria';
import { FileUploadService } from 'src/infra/storage/file-upload.service';

jest.mock('bcrypt', () => ({
  hash: jest.fn().mockResolvedValue('hash-novo'),
}));

/**
 * Troca de senha × logins ativos, com controller, `AssociadoService`,
 * `JwtAuthGuard`/`JwtStrategy` e verificação de sessão REAIS.
 *
 * Contrato que não pode quebrar: o app troca a senha (inclusive a troca
 * obrigatória do primeiro acesso) e CONTINUA usando o mesmo token. A
 * resposta do PATCH é a mesma de antes.
 */
describe('PATCH /associado/:id/password — revogação dos logins', () => {
  let app: INestApplication;
  let banco: SessoesEmMemoria;
  let abrir: AbrirSessaoService;

  const DONO = { id: 7, cpf: '11122233344' };
  const RESPOSTA = {
    message: 'Senha alterada com sucesso',
    primeiroLogin: false,
  };

  const prisma = {
    user: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    userPasswordChangeLog: { create: jest.fn() },
  };
  const http = () => clienteHttp(app);

  beforeAll(() => {
    prepararSegredoDeTeste();
  });

  beforeEach(async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    prisma.user.findUnique.mockResolvedValue({
      id: DONO.id,
      cpf: DONO.cpf,
      email: 'dono@x.com',
      name: 'Dono',
      baseOrigin: 'MAIS_PRIME',
    });
    prisma.user.update.mockResolvedValue({});
    prisma.userPasswordChangeLog.create.mockResolvedValue({});

    banco = new SessoesEmMemoria();
    const redis = new RedisEmMemoria().comoRedis();
    const cache = new CacheService(redis);
    abrir = new AbrirSessaoService(banco.comoRepositorio(), cache);

    const modulo = await Test.createTestingModule({
      imports: [...AUTENTICACAO_DE_TESTE.imports],
      controllers: [AssociadoController],
      providers: [
        ...AUTENTICACAO_DE_TESTE.providers,
        { provide: PrismaService, useValue: prisma },
        { provide: SessaoLoginRepository, useValue: banco.comoRepositorio() },
        { provide: CacheService, useValue: cache },
        { provide: LimitadorService, useValue: new LimitadorService(redis) },
        // Verificação de sessão REAL (sobrescreve a do apoio de teste).
        VerificarSessaoService,
        EncerrarSessaoService,
        PosseContaService,
        AssociadoService,
        { provide: AuthService, useValue: {} },
        { provide: FileUploadService, useValue: {} },
        { provide: SgaAuthService, useValue: {} },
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
    jest.clearAllMocks();
    jest.restoreAllMocks();
  });

  async function aparelho(nome: string) {
    const sid = await abrir.abrir({
      userId: DONO.id,
      baseOrigin: 'MAIS_PRIME',
      origem: 'LOGIN',
      contexto: { ip: '200.1.2.3', dispositivo: { id: nome } },
    });
    return bearer(tokenDoApp({ ...DONO, sessaoId: sid }));
  }

  it('primeiro acesso: troca obrigatória e o app segue com o MESMO token', async () => {
    const celular = await aparelho('celular');

    await http()
      .patch(`/associado/${DONO.id}/password`)
      .set(celular)
      .send({ newPassword: 'NovaSenha@1' })
      .expect(200, RESPOSTA);

    // Próxima chamada do app com o token de antes.
    await http().get(`/associado/${DONO.id}`).set(celular).expect(200);
    await http()
      .patch(`/associado/${DONO.id}/password`)
      .set(celular)
      .send({ newPassword: 'OutraSenha@2' })
      .expect(200, RESPOSTA);
  });

  it('associado troca a senha: o OUTRO aparelho cai (401), o atual continua', async () => {
    const celular = await aparelho('celular');
    const tablet = await aparelho('tablet');

    await http()
      .patch(`/associado/${DONO.id}/password`)
      .set(celular)
      .send({ newPassword: 'NovaSenha@1' })
      .expect(200, RESPOSTA);

    await http().get(`/associado/${DONO.id}`).set(tablet).expect(401);
    await http().get(`/associado/${DONO.id}`).set(celular).expect(200);
    expect(banco.eventos.at(-1)).toMatchObject({
      tipo: 'SESSAO_ENCERRADA',
      motivo: 'SENHA_ALTERADA',
      ator: `associado:${DONO.id}`,
    });
  });

  it('token antigo (sem `sid`) troca a senha e continua funcionando', async () => {
    const tablet = await aparelho('tablet');
    const antigo = bearer(tokenDoApp(DONO));

    await http()
      .patch(`/associado/${DONO.id}/password`)
      .set(antigo)
      .send({ newPassword: 'NovaSenha@1' })
      .expect(200, RESPOSTA);

    await http().get(`/associado/${DONO.id}`).set(antigo).expect(200);
    // As sessões registradas caem (não há "atual" para manter).
    await http().get(`/associado/${DONO.id}`).set(tablet).expect(401);
  });

  it('painel redefine a senha: todos os aparelhos caem; o painel não é afetado', async () => {
    const celular = await aparelho('celular');
    const tablet = await aparelho('tablet');
    const painel = bearer(tokenDoPainel({ id: 3, adminRole: 'ADMIN' }));

    await http()
      .patch(`/associado/${DONO.id}/password`)
      .set(painel)
      .send({ newPassword: 'Temp@123' })
      .expect(200, RESPOSTA);

    await http().get(`/associado/${DONO.id}`).set(celular).expect(401);
    await http().get(`/associado/${DONO.id}`).set(tablet).expect(401);
    await http().get(`/associado/${DONO.id}`).set(painel).expect(200);
    expect(banco.eventos.at(-1)).toMatchObject({
      motivo: 'SENHA_REDEFINIDA_POR_ADMIN',
      ator: 'painel:3',
    });
  });

  it('senha inválida: 400 de sempre e nenhum aparelho cai', async () => {
    const celular = await aparelho('celular');
    const tablet = await aparelho('tablet');

    const { body } = await http()
      .patch(`/associado/${DONO.id}/password`)
      .set(celular)
      .send({ newPassword: '123' })
      .expect(400);
    expect(body.message).toBe('Senha deve ter no mínimo 6 caracteres');

    await http().get(`/associado/${DONO.id}`).set(tablet).expect(200);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('associado não troca a senha de outro (403) e nada é revogado', async () => {
    const celular = await aparelho('celular');
    const outro = bearer(tokenDoApp({ id: 8, cpf: '55566677788' }));

    await http()
      .patch(`/associado/${DONO.id}/password`)
      .set(outro)
      .send({ newPassword: 'NovaSenha@1' })
      .expect(403);

    await http().get(`/associado/${DONO.id}`).set(celular).expect(200);
  });
});
