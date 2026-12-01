import { Logger, UnauthorizedException } from '@nestjs/common';
import type Redis from 'ioredis';
import type { ContextoDeAcesso } from 'src/auth/domain/sessao-login';
import { SessaoLoginRepository } from 'src/auth/repositories/sessao-login.repository';
import { AbrirSessaoService } from 'src/auth/services/sessoes/abrir-sessao.service';
import { ConsultarAcessosService } from 'src/auth/services/sessoes/consultar-acessos.service';
import { EncerrarSessaoService } from 'src/auth/services/sessoes/encerrar-sessao.service';
import { RegistrarFalhaDeLoginService } from 'src/auth/services/sessoes/registrar-falha-de-login.service';
import { VerificarSessaoService } from 'src/auth/services/sessoes/verificar-sessao.service';
import { PrismaService } from 'src/database/prisma.service';
import { CacheService } from 'src/infra/cache/cache.service';
import {
  TEST_DATABASE_URL,
  TEST_REDIS_URL,
  describeComBanco,
  limparChaves,
  redisDeTeste,
} from './ambiente';

const MARCA = `it-sessao-${process.pid}`;
/** Base fictícia: prefixo das chaves de cache desta execução. */
const BASE = `IT_SESSAO_${process.pid}`;

const ANDROID = {
  ip: '200.1.2.3',
  userAgent: 'okhttp/4.12.0',
  dispositivo: {
    id: `${MARCA}-android`,
    modelo: 'SM-A546E',
    versaoApp: '2.4.0',
  },
};

/**
 * Sessões de login contra o MariaDB real (transação, `updateMany`
 * condicional, colunas e índices da migration) e, com o Redis de teste, o
 * cache da verificação de verdade.
 */
describeComBanco('Banco real — sessões de login e histórico de acessos', () => {
  let prisma: PrismaService;
  let redis: Redis | null = null;
  let repositorio: SessaoLoginRepository;
  let abrir: AbrirSessaoService;
  let verificar: VerificarSessaoService;
  let encerrar: EncerrarSessaoService;
  let consultar: ConsultarAcessosService;
  let falha: RegistrarFalhaDeLoginService;
  let userId: number;
  const cpf = `8${String(process.pid).padStart(10, '0')}`.slice(0, 11);

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    prisma = new PrismaService();
    await prisma.$connect();

    // Sem Redis de teste, o cache roda "fora do ar" e tudo vai ao banco.
    redis = TEST_REDIS_URL ? redisDeTeste() : null;
    const cache = new CacheService(
      (redis ?? {
        get: () => Promise.reject(new Error('sem redis')),
        set: () => Promise.reject(new Error('sem redis')),
        del: () => Promise.reject(new Error('sem redis')),
      }) as unknown as Redis,
    );

    repositorio = new SessaoLoginRepository(prisma);
    abrir = new AbrirSessaoService(repositorio, cache);
    verificar = new VerificarSessaoService(repositorio, cache);
    encerrar = new EncerrarSessaoService(repositorio, cache);
    consultar = new ConsultarAcessosService(repositorio);
    falha = new RegistrarFalhaDeLoginService(repositorio);

    const usuario = await prisma.user.create({
      data: {
        name: MARCA,
        cpf,
        email: `${MARCA}@teste.local`,
        passwordHash: 'x',
        baseOrigin: 'MAIS_PRIME',
      },
    });
    userId = usuario.id;
  });

  afterAll(async () => {
    await prisma.acessoContaLog.deleteMany({ where: { userId } });
    await prisma.sessaoLogin.deleteMany({ where: { userId } });
    await prisma.user.delete({ where: { id: userId } }).catch(() => undefined);
    await prisma.$disconnect();
    if (redis) {
      await limparChaves(redis, `${BASE}:`);
      await redis.quit();
    }
    jest.restoreAllMocks();
  });

  beforeEach(async () => {
    await prisma.acessoContaLog.deleteMany({ where: { userId } });
    await prisma.sessaoLogin.deleteMany({ where: { userId } });
  });

  const entrar = (contexto: ContextoDeAcesso = ANDROID) =>
    abrir.abrir({ userId, baseOrigin: BASE, origem: 'LOGIN', contexto });

  it('grava sessão e evento com os campos da migration (tamanhos cortados)', async () => {
    const sid = await entrar({
      ip: '::ffff:200.1.2.3',
      userAgent: 'u'.repeat(900),
      dispositivo: {
        id: `${MARCA}-x`,
        modelo: 'm'.repeat(300),
        versaoApp: 240 as never,
      },
    });

    const sessao = await prisma.sessaoLogin.findUniqueOrThrow({
      where: { id: sid },
    });
    expect(sessao).toMatchObject({
      userId,
      baseOrigin: BASE,
      origem: 'LOGIN',
      // User-Agent sem pista de plataforma e o app não informou.
      plataforma: 'DESCONHECIDA',
      ipCriacao: '200.1.2.3',
      versaoApp: '240',
      encerradaEm: null,
    });
    expect(sessao.userAgent).toHaveLength(500);
    expect(sessao.dispositivoModelo).toHaveLength(100);
    expect(sessao.expiraEm.getTime() - sessao.criadaEm.getTime()).toBe(
      300 * 86_400_000,
    );

    const eventos = await prisma.acessoContaLog.findMany({ where: { userId } });
    expect(eventos).toEqual([
      expect.objectContaining({ tipo: 'LOGIN', sessaoId: sid }),
    ]);
  });

  it('novo login no mesmo aparelho encerra o anterior na mesma transação', async () => {
    const primeira = await entrar();
    const segunda = await entrar();

    const ativas = await consultar.sessoesAtivas(userId, segunda);
    expect(ativas.sessoes.map((s) => s.id)).toEqual([segunda]);

    const antiga = await prisma.sessaoLogin.findUniqueOrThrow({
      where: { id: primeira },
    });
    expect(antiga.motivoEncerramento).toBe('SUBSTITUIDA_NO_MESMO_DISPOSITIVO');
  });

  it('dez encerramentos simultâneos da mesma sessão geram UM evento', async () => {
    const sid = await entrar();

    const resultados = await Promise.allSettled(
      Array.from({ length: 10 }, () =>
        encerrar.encerrarDoAssociado(userId, sid, undefined, ANDROID),
      ),
    );

    expect(resultados.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const eventos = await prisma.acessoContaLog.count({
      where: { userId, tipo: 'SESSAO_ENCERRADA' },
    });
    expect(eventos).toBe(1);
  });

  it('logout derruba o token na próxima verificação (cache apagado)', async () => {
    const sid = await entrar();
    await verificar.verificar(sid, { userId, base: BASE, ip: '10.0.0.1' });

    await encerrar.logout(userId, sid, ANDROID);

    await expect(
      verificar.verificar(sid, { userId, base: BASE }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('a verificação grava a última atividade e o último IP', async () => {
    const sid = await entrar();
    await prisma.sessaoLogin.update({
      where: { id: sid },
      data: { ultimaAtividadeEm: new Date('2026-01-01T00:00:00Z') },
    });
    if (redis) await limparChaves(redis, `${BASE}:`);

    await verificar.verificar(sid, { userId, base: BASE, ip: '10.9.9.9' });

    const sessao = await prisma.sessaoLogin.findUniqueOrThrow({
      where: { id: sid },
    });
    expect(sessao.ultimoIp).toBe('10.9.9.9');
    expect(sessao.ultimaAtividadeEm.getTime()).toBeGreaterThan(
      Date.now() - 60_000,
    );
  });

  it('sessão vencida não aparece como ativa', async () => {
    const sid = await entrar();
    await prisma.sessaoLogin.update({
      where: { id: sid },
      data: { expiraEm: new Date(Date.now() - 1000) },
    });
    expect((await consultar.sessoesAtivas(userId)).total).toBe(0);
  });

  it('histórico com falha, login e encerramento pelo painel, paginado', async () => {
    await falha.registrar(cpf, ANDROID);
    await entrar();
    await entrar({
      ...ANDROID,
      dispositivo: { ...ANDROID.dispositivo, id: `${MARCA}-ios` },
    });
    await encerrar.encerrarPeloPainel({ id: 1, doPainel: true }, userId, null, {
      ip: '10.1.1.1',
      userAgent: 'Mozilla/5.0',
    });

    const historico = await consultar.historico(userId, 1, 3);
    expect(historico.total).toBe(5);
    expect(historico.itens).toHaveLength(3);
    expect(historico.itens.map((e) => e.tipo)).toEqual([
      'SESSAO_ENCERRADA',
      'SESSAO_ENCERRADA',
      'LOGIN',
    ]);
    expect(historico.itens[0]).toMatchObject({
      ator: 'painel:1',
      motivo: 'ENCERRADA_PELO_PAINEL',
    });
    const ultima = await consultar.historico(userId, 2, 3);
    expect(ultima.itens.map((e) => e.tipo)).toEqual(['LOGIN', 'LOGIN_FALHOU']);
  });
});
