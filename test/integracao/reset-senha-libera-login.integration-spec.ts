import {
  Global,
  INestApplication,
  Logger,
  Module,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcrypt';
import type Redis from 'ioredis';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DatabaseModule } from 'src/database/database.module';
import { PrismaService } from 'src/database/prisma.service';
import { PosseContaService } from 'src/infra/auth/posse-conta.service';
import {
  prepararSegredoDeTeste,
  tokenDoPainel,
} from 'src/infra/auth/testing/jwt-de-teste';
import { CacheModule } from 'src/infra/cache/cache.module';
import { AllExceptionsFilter } from 'src/infra/filters/all-exceptions.filter';
import { MailService } from 'src/infra/mail/mail.service';
import { RateLimitModule } from 'src/infra/rate-limit/rate-limit.module';
import { RedisModule } from 'src/infra/redis/redis.module';
import { FileUploadService } from 'src/infra/storage/file-upload.service';
import { SgaAuthService } from 'src/integrations/hinova/sga-auth.service';
import {
  TEST_DATABASE_URL,
  TEST_REDIS_URL,
  limparChaves,
  opcoesDoRedisDeTeste,
  redisDeTeste,
} from './ambiente';

const MARCA = `it-reset-libera-${process.pid}`;
const SENHA_NOVA = 'Nova@Senha1';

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
 * Reset de senha pelo painel × bloqueio por tentativas de login, com o
 * interceptor de limite, o script Lua no Redis e o MariaDB REAIS.
 *
 * Caso de produção (12/2026): o associado errou a senha 20 vezes em uma
 * hora, o atendente redefiniu a senha no painel e o login com a senha certa
 * seguiu recusado (429) até a janela vencer — no app, "senha incorreta".
 */
describeComBancoERedis('HTTP real — reset pelo painel libera o login', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let redis: Redis;
  const ids: number[] = [];
  let sequencia = 0;
  const http = () => request(app.getHttpServer() as App);
  const painel = {
    Authorization: `Bearer ${tokenDoPainel({ id: 1, adminRole: 'COBRANCA' })}`,
  };

  const ENVS = [
    'DATABASE_URL',
    'REDIS_HOST',
    'REDIS_PORT',
    'REDIS_DB',
    'TENANT_BASES',
    'JWT_SECRET',
  ] as const;
  const envAntes = Object.fromEntries(ENVS.map((k) => [k, process.env[k]]));

  async function novoAssociado(): Promise<{ id: number; cpf: string }> {
    sequencia += 1;
    const cpf =
      `6${String(process.pid).padStart(8, '0')}${String(sequencia).padStart(2, '0')}`.slice(
        0,
        11,
      );
    const usuario = await prisma.user.create({
      data: {
        name: MARCA,
        cpf,
        email: `${MARCA}-${sequencia}@teste.local`,
        passwordHash: await bcrypt.hash('Senha@Antiga1', 4),
        baseOrigin: 'MAIS_PRIME',
      },
    });
    ids.push(usuario.id);
    return { id: usuario.id, cpf };
  }

  const login = (cpf: string, password: string) =>
    http().post('/auth/login').send({ cpf, password });

  const redefinirPeloPainel = (id: number) =>
    http()
      .patch(`/associado/${id}/password`)
      .set(painel)
      .send({ newPassword: SENHA_NOVA })
      .expect(200, {
        message: 'Senha alterada com sucesso',
        primeiroLogin: false,
      });

  /** Como se as tentativas fossem espaçadas: zera só a janela de 1 minuto. */
  const virarOMinuto = (cpf: string) =>
    redis.del(`rl:-:autenticacao:0:id:${cpf}`);

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    const opcoes = opcoesDoRedisDeTeste();
    process.env.REDIS_HOST = opcoes.host;
    process.env.REDIS_PORT = String(opcoes.port);
    process.env.REDIS_DB = String(opcoes.db);
    // Ver `sessao-login-http.integration-spec.ts`: tenant e segredo fixos,
    // antes de importar o `AuthModule`.
    process.env.TENANT_BASES = 'MAIS_PRIME:,MAIS_PRIME_RS:_RS';
    prepararSegredoDeTeste();
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { AuthModule } = require('src/auth/auth.module') as {
      AuthModule: new () => unknown;
    };
    const { AssociadoController } =
      require('src/associado/controllers/associado.controller') as {
        AssociadoController: new () => unknown;
      };
    const { AssociadoService } =
      require('src/associado/services/associado.service') as {
        AssociadoService: new () => unknown;
      };
    /* eslint-enable @typescript-eslint/no-require-imports */

    const modulo = await Test.createTestingModule({
      imports: [
        DatabaseModule,
        RedisModule,
        CacheModule,
        RateLimitModule,
        MailDeTesteModule,
        AuthModule,
      ],
      controllers: [AssociadoController],
      providers: [
        AssociadoService,
        PosseContaService,
        // Fora do caminho da troca de senha.
        { provide: SgaAuthService, useValue: {} },
        { provide: FileUploadService, useValue: {} },
      ],
    }).compile();
    app = modulo.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();

    prisma = app.get(PrismaService);
    redis = redisDeTeste();
  });

  afterAll(async () => {
    for (const k of ENVS) {
      if (envAntes[k] === undefined) delete process.env[k];
      else process.env[k] = envAntes[k];
    }
    if (redis) {
      await limparChaves(redis, 'rl:-:autenticacao:');
      await limparChaves(redis, 'rl:-:recuperacao_senha:');
      await redis.quit();
    }
    if (!app) return;
    const doTeste = { userId: { in: ids } };
    await prisma.userPasswordChangeLog.deleteMany({ where: doTeste });
    await prisma.acessoContaLog.deleteMany({ where: doTeste });
    await prisma.sessaoLogin.deleteMany({ where: doTeste });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
    jest.restoreAllMocks();
  });

  it('5 senhas erradas no minuto: bloqueado; o reset pelo painel libera na hora', async () => {
    const { id, cpf } = await novoAssociado();
    for (let i = 0; i < 5; i++) await login(cpf, `errada-${i}`).expect(401);
    const { body: bloqueado } = await login(cpf, 'Senha@Antiga1').expect(429);
    // É o texto que o app mostra na caixa de erro do login.
    expect(bloqueado).toMatchObject({
      message:
        'Após 5 tentativas incorretas, seu acesso foi bloqueado temporariamente. ' +
        'Tente novamente em 1 minuto. ' +
        'Para redefinir a senha agora, entre em contato com o suporte.',
      code: 'LIMITE_DE_REQUISICOES',
      bloqueio: 'LOGIN_BLOQUEADO',
    });

    await redefinirPeloPainel(id);

    await login(cpf, SENHA_NOVA).expect(201);
    await login(cpf, 'Senha@Antiga1').expect(401);
  });

  it('20 senhas erradas na hora (o caso de produção): o reset pelo painel libera', async () => {
    const { id, cpf } = await novoAssociado();
    for (let i = 0; i < 20; i++) {
      await virarOMinuto(cpf);
      await login(cpf, `errada-${i}`).expect(401);
    }
    await virarOMinuto(cpf);
    const bloqueado = await login(cpf, 'Senha@Antiga1').expect(429);
    expect(Number(bloqueado.headers['retry-after'])).toBeGreaterThan(3000);
    expect(bloqueado.body.message).toMatch(
      /^Após 20 tentativas incorretas, seu acesso foi bloqueado temporariamente\. Tente novamente em (1 hora|\d+ minutos)\. /,
    );

    await redefinirPeloPainel(id);

    expect(await redis.keys(`rl:-:autenticacao:*:id:${cpf}`)).toEqual([]);
    await login(cpf, SENHA_NOVA).expect(201);
  });

  it('o reset de uma conta não libera o bloqueio de outra', async () => {
    const resetada = await novoAssociado();
    const outra = await novoAssociado();
    for (let i = 0; i < 5; i++) {
      await login(outra.cpf, `errada-${i}`).expect(401);
    }

    await redefinirPeloPainel(resetada.id);

    await login(outra.cpf, 'Senha@Antiga1').expect(429);
  });

  it('o reset pelo painel funciona com a recuperação de senha do associado bloqueada', async () => {
    const { id, cpf } = await novoAssociado();
    const esqueci = () => http().post('/auth/reset-password').send({ cpf });
    for (let i = 0; i < 3; i++) await esqueci().expect(201);
    const { body: bloqueado } = await esqueci().expect(429);
    expect(bloqueado).toMatchObject({
      bloqueio: 'RECUPERACAO_DE_SENHA_BLOQUEADA',
      message:
        'Você já pediu a recuperação de senha 3 vezes. ' +
        'Tente novamente em 1 hora. ' +
        'Para redefinir a senha agora, entre em contato com o suporte.',
    });

    await redefinirPeloPainel(id);

    await login(cpf, SENHA_NOVA).expect(201);
  });

  it('depois de liberado, o freio volta a contar do zero', async () => {
    const { id, cpf } = await novoAssociado();
    for (let i = 0; i < 5; i++) await login(cpf, `errada-${i}`).expect(401);
    await redefinirPeloPainel(id);

    for (let i = 0; i < 5; i++) await login(cpf, `errada-${i}`).expect(401);
    await login(cpf, SENHA_NOVA).expect(429);
  });
});
