import {
  Global,
  INestApplication,
  Logger,
  Module,
  ValidationPipe,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcrypt';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DatabaseModule } from 'src/database/database.module';
import { PrismaService } from 'src/database/prisma.service';
import { CacheModule } from 'src/infra/cache/cache.module';
import { AllExceptionsFilter } from 'src/infra/filters/all-exceptions.filter';
import { MailService } from 'src/infra/mail/mail.service';
import { RedisModule } from 'src/infra/redis/redis.module';
import { prepararSegredoDeTeste } from 'src/infra/auth/testing/jwt-de-teste';
import {
  TEST_DATABASE_URL,
  TEST_REDIS_URL,
  opcoesDoRedisDeTeste,
} from './ambiente';

const MARCA = `it-login-http-${process.pid}`;
const SENHA = 'Senha@123';

/** E-mail de verdade não sai: a redefinição só precisa que o envio "dê certo". */
@Global()
@Module({
  providers: [
    {
      provide: MailService,
      useValue: { sendPasswordReset: () => Promise.resolve() },
    },
  ],
  exports: [MailService],
})
class MailDeTesteModule {}

const describeComBancoERedis =
  TEST_DATABASE_URL && TEST_REDIS_URL ? describe : describe.skip;

/**
 * Ponta a ponta com a fiação REAL do `AuthModule` (Nest DI, `JwtStrategy`,
 * guards, Prisma no MariaDB e cache no Redis): login com dispositivo, lista
 * de sessões, histórico, logout e recusa do token encerrado.
 */
describeComBancoERedis('HTTP real — rastreabilidade de login', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let userId: number;
  const cpf = `7${String(process.pid).padStart(10, '0')}`.slice(0, 11);
  const http = () => request(app.getHttpServer() as App);

  const ENVS = [
    'DATABASE_URL',
    'REDIS_HOST',
    'REDIS_PORT',
    'REDIS_DB',
    'TENANT_BASES',
    'JWT_SECRET',
  ] as const;
  const envAntes = Object.fromEntries(ENVS.map((k) => [k, process.env[k]]));

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    const redis = opcoesDoRedisDeTeste();
    process.env.REDIS_HOST = redis.host;
    process.env.REDIS_PORT = String(redis.port);
    process.env.REDIS_DB = String(redis.db);
    // Ao ser instanciado, o Prisma Client carrega o `.env` da máquina (sem
    // sobrescrever o que já existe). Tenant e segredo ficam fixos aqui para o
    // teste não depender dele; o segredo vem ANTES de importar o
    // `AuthModule`, que o lê na importação (o `JwtStrategy` lê na construção).
    process.env.TENANT_BASES = 'MAIS_PRIME:,MAIS_PRIME_RS:_RS';
    prepararSegredoDeTeste();
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { AuthModule } = require('src/auth/auth.module') as {
      AuthModule: new () => unknown;
    };

    const modulo = await Test.createTestingModule({
      imports: [
        DatabaseModule,
        RedisModule,
        CacheModule,
        MailDeTesteModule,
        AuthModule,
      ],
    }).compile();
    app = modulo.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();

    prisma = app.get(PrismaService);
    const usuario = await prisma.user.create({
      data: {
        name: MARCA,
        cpf,
        email: `${MARCA}@teste.local`,
        passwordHash: await bcrypt.hash(SENHA, 4),
        baseOrigin: 'MAIS_PRIME',
      },
    });
    userId = usuario.id;
  });

  afterAll(async () => {
    for (const k of ENVS) {
      if (envAntes[k] === undefined) delete process.env[k];
      else process.env[k] = envAntes[k];
    }
    if (!app) return;
    await prisma.acessoContaLog.deleteMany({ where: { userId } });
    await prisma.sessaoLogin.deleteMany({ where: { userId } });
    await prisma.user.delete({ where: { id: userId } }).catch(() => undefined);
    await app.close();
    jest.restoreAllMocks();
  });

  it('login → sessões → histórico → logout → token recusado', async () => {
    // Senha errada: 401 de sempre, e a tentativa entra no histórico.
    await http()
      .post('/auth/login')
      .send({ cpf, password: 'errada' })
      .expect(401);

    const { body: login } = await http()
      .post('/auth/login')
      .set('User-Agent', 'okhttp/4.12.0')
      .send({
        cpf,
        password: SENHA,
        dispositivo: {
          id: `${MARCA}-android`,
          modelo: 'SM-A546E',
          plataforma: 'android',
          versaoSistema: '14',
          versaoApp: '2.4.0',
        },
      })
      .expect(201);
    // Contrato do app: só `access_token`.
    expect(Object.keys(login as object)).toEqual(['access_token']);
    const token = login.access_token as string;
    const { sid } = new JwtService().decode<{ sid: string }>(token);
    const auth = { Authorization: `Bearer ${token}` };

    // Rota já existente segue funcionando com o token novo.
    await http().get('/auth/me').set(auth).expect(200);

    const { body: sessoes } = await http()
      .get('/auth/sessoes')
      .set(auth)
      .expect(200);
    expect(sessoes.total).toBe(1);
    expect(sessoes.sessoes[0]).toMatchObject({
      id: sid,
      atual: true,
      plataforma: 'ANDROID',
      dispositivoModelo: 'SM-A546E',
      versaoApp: '2.4.0',
    });

    const { body: acessos } = await http()
      .get('/auth/acessos')
      .set(auth)
      .expect(200);
    expect(acessos.itens.map((e: { tipo: string }) => e.tipo)).toEqual([
      'LOGIN',
      'LOGIN_FALHOU',
    ]);

    await http()
      .post('/auth/logout')
      .set(auth)
      .expect(200, { encerrada: true });
    await http().get('/auth/me').set(auth).expect(401);
  });

  it('"esqueci minha senha" NÃO derruba os logins (rota pública, só pede CPF)', async () => {
    const { body: login } = await http()
      .post('/auth/login')
      .send({ cpf, password: SENHA })
      .expect(201);
    const auth = { Authorization: `Bearer ${login.access_token as string}` };

    const { body: reset } = await http()
      .post('/auth/reset-password')
      .send({ cpf })
      .expect(201);
    // Contrato de sempre.
    expect(reset).toEqual({
      message: 'Nova senha enviada para o e-mail informado',
      email: `${MARCA}@teste.local`,
    });

    // O token de antes continua valendo e a sessão segue ativa.
    await http().get('/auth/me').set(auth).expect(200);
    const { body: sessoes } = await http()
      .get('/auth/sessoes')
      .set(auth)
      .expect(200);
    expect(sessoes.total).toBe(1);
  });
});
