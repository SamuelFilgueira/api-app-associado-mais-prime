import { Logger, UnauthorizedException } from '@nestjs/common';
import type { ContextoDeAcesso } from 'src/auth/domain/sessao-login';
import { JwtService } from '@nestjs/jwt';
import { AuthService } from 'src/auth/services/auth.service';
import { AbrirSessaoService } from 'src/auth/services/sessoes/abrir-sessao.service';
import { ConsultarAcessosService } from 'src/auth/services/sessoes/consultar-acessos.service';
import {
  EncerrarSessaoService,
  SESSAO_NAO_ENCONTRADA,
} from 'src/auth/services/sessoes/encerrar-sessao.service';
import { RegistrarFalhaDeLoginService } from 'src/auth/services/sessoes/registrar-falha-de-login.service';
import {
  MSG_SESSAO_ENCERRADA,
  VerificarSessaoService,
  chaveDaSessao,
} from 'src/auth/services/sessoes/verificar-sessao.service';
import { SessoesEmMemoria } from 'src/auth/testing/sessoes-em-memoria';
import { PrismaService } from 'src/database/prisma.service';
import { CacheService } from 'src/infra/cache/cache.service';
import { MailService } from 'src/infra/mail/mail.service';
import { RedisEmMemoria } from 'src/infra/redis/testing/redis-em-memoria';
import { DomainError } from 'src/shared/erros/erros';

const SEGREDO = 'segredo-de-teste';
const ASSOCIADO = { id: 7, cpf: '11122233344', baseOrigin: 'MAIS_PRIME' };
const ANDROID = {
  ip: '::ffff:200.1.2.3',
  userAgent: 'okhttp/4.12.0',
  dispositivo: {
    id: 'inst-android',
    modelo: 'SM-A546E',
    fabricante: 'samsung',
    plataforma: 'android',
    versaoSistema: '14',
    versaoApp: '2.4.0',
  },
};
const IPHONE = {
  ip: '177.9.8.7',
  userAgent: 'AppAssociado/42 CFNetwork/1494.0.7 Darwin/23.4.0',
  dispositivo: {
    id: 'inst-iphone',
    modelo: 'iPhone 15',
    versaoSistema: '18.1',
  },
};

/**
 * Ciclo da sessão de login, do login ao encerramento, com os casos de uso
 * reais sobre o repositório em memória e o `CacheService` sobre um Redis em
 * memória.
 */
describe('Rastreabilidade de login — casos de uso', () => {
  let banco: SessoesEmMemoria;
  let redis: RedisEmMemoria;
  let cache: CacheService;
  let auth: AuthService;
  let verificar: VerificarSessaoService;
  let encerrar: EncerrarSessaoService;
  let consultar: ConsultarAcessosService;
  let falha: RegistrarFalhaDeLoginService;
  const jwt = new JwtService({ secret: SEGREDO });

  const prisma = {
    user: {
      findUnique: jest.fn(() =>
        Promise.resolve({
          id: ASSOCIADO.id,
          cpf: ASSOCIADO.cpf,
          name: 'Associado',
          role: 'USER',
          baseOrigin: ASSOCIADO.baseOrigin,
        }),
      ),
    },
  };

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    banco = new SessoesEmMemoria();
    banco.usuarios.set(ASSOCIADO.cpf, ASSOCIADO.id);
    redis = new RedisEmMemoria();
    cache = new CacheService(redis.comoRedis());
    const repo = banco.comoRepositorio();
    auth = new AuthService(
      prisma as unknown as PrismaService,
      jwt,
      {} as MailService,
      new AbrirSessaoService(repo, cache),
    );
    verificar = new VerificarSessaoService(repo, cache);
    encerrar = new EncerrarSessaoService(repo, cache);
    consultar = new ConsultarAcessosService(repo);
    falha = new RegistrarFalhaDeLoginService(repo);
  });

  afterEach(() => jest.restoreAllMocks());

  async function entrar(
    contexto: ContextoDeAcesso = ANDROID,
    origem?: 'PRIMEIRO_ACESSO',
  ) {
    const { access_token } = await auth.login(
      { cpf: ASSOCIADO.cpf, id: ASSOCIADO.id },
      { ...contexto, ...(origem ? { origem } : {}) },
    );
    return jwt.decode<{ sid: string; sub: number }>(access_token).sid;
  }

  describe('login', () => {
    it('abre a sessão com IP, User-Agent e dispositivo, e põe o `sid` no token', async () => {
      const { access_token } = await auth.login(
        { cpf: ASSOCIADO.cpf, id: ASSOCIADO.id },
        { origem: 'LOGIN', ...ANDROID },
      );
      const payload = jwt.verify<Record<string, unknown>>(access_token);

      // Claims de sempre continuam no token.
      expect(payload).toMatchObject({
        sub: ASSOCIADO.id,
        cpf: ASSOCIADO.cpf,
        role: 'USER',
        baseOrigin: 'MAIS_PRIME',
      });
      const sessao = banco.sessoes.get(payload.sid as string);
      expect(sessao).toMatchObject({
        userId: ASSOCIADO.id,
        baseOrigin: 'MAIS_PRIME',
        origem: 'LOGIN',
        dispositivoId: 'inst-android',
        dispositivoModelo: 'SM-A546E',
        fabricante: 'samsung',
        plataforma: 'ANDROID',
        versaoSistema: '14',
        versaoApp: '2.4.0',
        ipCriacao: '200.1.2.3',
        userAgent: 'okhttp/4.12.0',
        encerradaEm: null,
      });
      expect(banco.eventos).toEqual([
        expect.objectContaining({
          tipo: 'LOGIN',
          sessaoId: payload.sid,
          ipAddress: '200.1.2.3',
          dispositivoModelo: 'SM-A546E',
        }),
      ]);
    });

    it('sem contexto (chamada interna) também abre sessão', async () => {
      const { access_token } = await auth.login({
        cpf: ASSOCIADO.cpf,
        id: ASSOCIADO.id,
      });
      const { sid } = jwt.decode<{ sid: string }>(access_token);
      expect(banco.sessoes.get(sid)).toMatchObject({
        origem: 'LOGIN',
        plataforma: 'DESCONHECIDA',
        ipCriacao: null,
      });
    });

    it('primeiro acesso fica registrado como PRIMEIRO_ACESSO', async () => {
      const sid = await entrar(IPHONE, 'PRIMEIRO_ACESSO');
      expect(banco.sessoes.get(sid)?.origem).toBe('PRIMEIRO_ACESSO');
      expect(banco.eventos[0].tipo).toBe('PRIMEIRO_ACESSO');
    });

    it('falha ao gravar a sessão derruba o login (não emite token sem sessão)', async () => {
      banco.fora = true;
      await expect(
        auth.login({ cpf: ASSOCIADO.cpf, id: ASSOCIADO.id }, ANDROID),
      ).rejects.toThrow('banco fora do ar');
    });

    it('novo login no mesmo aparelho encerra a sessão anterior daquele aparelho', async () => {
      const primeira = await entrar(ANDROID);
      const doIphone = await entrar(IPHONE);
      await verificar.verificar(primeira, {
        userId: ASSOCIADO.id,
        base: 'MAIS_PRIME',
      });

      const segunda = await entrar(ANDROID);

      expect(banco.sessoes.get(primeira)).toMatchObject({
        motivoEncerramento: 'SUBSTITUIDA_NO_MESMO_DISPOSITIVO',
      });
      expect(banco.sessoes.get(doIphone)?.encerradaEm).toBeNull();
      expect(banco.sessoes.get(segunda)?.encerradaEm).toBeNull();
      // O cache da verificação foi apagado: o token antigo cai na hora.
      await expect(
        verificar.verificar(primeira, {
          userId: ASSOCIADO.id,
          base: 'MAIS_PRIME',
        }),
      ).rejects.toThrow(MSG_SESSAO_ENCERRADA);
    });

    it('sem `dispositivo.id` (app antigo) não encerra nada', async () => {
      const a = await entrar({ ...ANDROID, dispositivo: undefined as never });
      const b = await entrar({ ...ANDROID, dispositivo: undefined as never });
      expect(banco.sessoes.get(a)?.encerradaEm).toBeNull();
      expect(banco.sessoes.get(b)?.encerradaEm).toBeNull();
    });
  });

  describe('login recusado', () => {
    it('CPF de conta existente: grava LOGIN_FALHOU com o retrato do acesso', async () => {
      await falha.registrar(ASSOCIADO.cpf, ANDROID);
      expect(banco.eventos).toEqual([
        expect.objectContaining({
          userId: ASSOCIADO.id,
          tipo: 'LOGIN_FALHOU',
          sessaoId: null,
          ipAddress: '200.1.2.3',
          plataforma: 'ANDROID',
        }),
      ]);
    });

    it('CPF sem conta: não grava nada', async () => {
      await falha.registrar('99999999999', ANDROID);
      expect(banco.eventos).toEqual([]);
    });
  });

  describe('verificação por requisição', () => {
    it('sessão ativa passa e a atividade é gravada só na ida ao banco', async () => {
      const sid = await entrar();
      const ler = jest.spyOn(banco, 'estado');
      const marcar = jest.spyOn(banco, 'marcarAtividade');

      await verificar.verificar(sid, {
        userId: ASSOCIADO.id,
        base: 'MAIS_PRIME',
        ip: '10.0.0.9',
      });
      await verificar.verificar(sid, {
        userId: ASSOCIADO.id,
        base: 'MAIS_PRIME',
        ip: '10.0.0.10',
      });

      expect(ler).toHaveBeenCalledTimes(1);
      expect(marcar).toHaveBeenCalledTimes(1);
      expect(banco.sessoes.get(sid)?.ultimoIp).toBe('10.0.0.9');
    });

    it('sessão de outro usuário ou inexistente → 401', async () => {
      const sid = await entrar();
      await expect(
        verificar.verificar(sid, { userId: 999, base: 'MAIS_PRIME' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(
        verificar.verificar('00000000-0000-4000-8000-000000000000', {
          userId: ASSOCIADO.id,
          base: 'MAIS_PRIME',
        }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('sessão vencida → 401', async () => {
      const sid = await entrar();
      banco.sessoes.get(sid)!.expiraEm = new Date(Date.now() - 1000);
      await expect(
        verificar.verificar(sid, { userId: ASSOCIADO.id, base: 'MAIS_PRIME' }),
      ).rejects.toThrow(MSG_SESSAO_ENCERRADA);
    });

    it('banco e Redis fora: libera a requisição (política documentada)', async () => {
      const sid = await entrar();
      banco.fora = true;
      redis.fora = true;
      await expect(
        verificar.verificar(sid, { userId: ASSOCIADO.id, base: 'MAIS_PRIME' }),
      ).resolves.toBeUndefined();
    });

    it('Redis fora com o banco de pé: segue verificando no banco', async () => {
      const sid = await entrar();
      redis.fora = true;
      await encerrar.logout(ASSOCIADO.id, sid, ANDROID);
      await expect(
        verificar.verificar(sid, { userId: ASSOCIADO.id, base: 'MAIS_PRIME' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('falha ao gravar a atividade não recusa a requisição', async () => {
      const sid = await entrar();
      jest
        .spyOn(banco, 'marcarAtividade')
        .mockRejectedValue(new Error('deadlock'));
      await expect(
        verificar.verificar(sid, { userId: ASSOCIADO.id, base: 'MAIS_PRIME' }),
      ).resolves.toBeUndefined();
    });
  });

  describe('encerramento', () => {
    it('logout encerra a sessão do token e derruba o token já em cache', async () => {
      const sid = await entrar();
      await verificar.verificar(sid, {
        userId: ASSOCIADO.id,
        base: 'MAIS_PRIME',
      });
      expect(
        await redis.get(`MAIS_PRIME:${chaveDaSessao(sid)}`),
      ).not.toBeNull();

      await expect(
        encerrar.logout(ASSOCIADO.id, sid, ANDROID),
      ).resolves.toEqual({
        encerrada: true,
      });

      await expect(
        verificar.verificar(sid, { userId: ASSOCIADO.id, base: 'MAIS_PRIME' }),
      ).rejects.toThrow(MSG_SESSAO_ENCERRADA);
      expect(banco.eventos.at(-1)).toMatchObject({
        tipo: 'LOGOUT',
        motivo: 'LOGOUT',
        ator: 'associado:7',
        sessaoId: sid,
      });
    });

    it('logout com token antigo (sem `sid`) responde sem efeito', async () => {
      await expect(
        encerrar.logout(ASSOCIADO.id, undefined, ANDROID),
      ).resolves.toEqual({ encerrada: false });
      expect(banco.eventos).toEqual([]);
    });

    it('logout repetido não grava segundo evento', async () => {
      const sid = await entrar();
      await encerrar.logout(ASSOCIADO.id, sid, ANDROID);
      await expect(
        encerrar.logout(ASSOCIADO.id, sid, ANDROID),
      ).resolves.toEqual({
        encerrada: false,
      });
      expect(banco.eventos.filter((e) => e.tipo === 'LOGOUT')).toHaveLength(1);
    });

    it('associado encerra o login de outro aparelho', async () => {
      const android = await entrar(ANDROID);
      const iphone = await entrar(IPHONE);

      await encerrar.encerrarDoAssociado(
        ASSOCIADO.id,
        iphone,
        android,
        ANDROID,
      );

      expect(banco.sessoes.get(iphone)).toMatchObject({
        motivoEncerramento: 'ENCERRADA_PELO_ASSOCIADO',
        encerradaPor: 'associado:7',
      });
      expect(banco.eventos.at(-1)).toMatchObject({
        tipo: 'SESSAO_ENCERRADA',
        // Retrato de quem encerrou (o Android).
        dispositivoModelo: 'SM-A546E',
      });
    });

    it('sessão de outro associado ou já encerrada → 404 SESSAO_NAO_ENCONTRADA', async () => {
      const sid = await entrar();
      const erro = await encerrar
        .encerrarDoAssociado(999, sid, undefined, ANDROID)
        .catch((e: unknown) => e);
      expect(erro).toBeInstanceOf(DomainError);
      expect(erro).toMatchObject({ code: SESSAO_NAO_ENCONTRADA, status: 404 });
      expect(banco.sessoes.get(sid)?.encerradaEm).toBeNull();
    });

    it('"sair dos outros aparelhos" mantém só a sessão atual', async () => {
      const android = await entrar(ANDROID);
      await entrar(IPHONE);
      await entrar({ ...IPHONE, dispositivo: { id: 'tablet' } as never });

      await expect(
        encerrar.encerrarOutras(ASSOCIADO.id, android, ANDROID),
      ).resolves.toEqual({ encerradas: 2 });

      const ativas = await consultar.sessoesAtivas(ASSOCIADO.id, android);
      expect(ativas.total).toBe(1);
      expect(ativas.sessoes[0]).toMatchObject({ id: android, atual: true });
    });

    it('painel encerra todas, com o usuário do painel como ator', async () => {
      await entrar(ANDROID);
      await entrar(IPHONE);

      await expect(
        encerrar.encerrarPeloPainel(
          { id: 3, doPainel: true },
          ASSOCIADO.id,
          null,
          { ip: '10.1.1.1', userAgent: 'Mozilla/5.0' },
        ),
      ).resolves.toEqual({ encerradas: 2 });

      expect((await consultar.sessoesAtivas(ASSOCIADO.id)).total).toBe(0);
      const encerramentos = banco.eventos.filter(
        (e) => e.tipo === 'SESSAO_ENCERRADA',
      );
      expect(encerramentos).toHaveLength(2);
      for (const e of encerramentos) {
        expect(e).toMatchObject({
          motivo: 'ENCERRADA_PELO_PAINEL',
          ator: 'painel:3',
          ipAddress: '10.1.1.1',
          dispositivoModelo: null,
        });
      }
    });

    it('ADMIN legado do app aparece como admin-app no histórico', async () => {
      const sid = await entrar();
      await encerrar.encerrarPeloPainel(
        { id: 50, doPainel: false },
        ASSOCIADO.id,
        sid,
        {},
      );
      expect(banco.sessoes.get(sid)?.encerradaPor).toBe('admin-app:50');
    });
  });

  describe('consulta', () => {
    it('lista os logins ativos com o aparelho e marca o atual', async () => {
      const android = await entrar(ANDROID);
      const iphone = await entrar(IPHONE);

      const resposta = await consultar.sessoesAtivas(ASSOCIADO.id, iphone);

      expect(resposta.total).toBe(2);
      expect(resposta.sessoes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: android,
            atual: false,
            plataforma: 'ANDROID',
            dispositivoModelo: 'SM-A546E',
          }),
          expect.objectContaining({
            id: iphone,
            atual: true,
            plataforma: 'IOS',
            dispositivoModelo: 'iPhone 15',
            ipCriacao: '177.9.8.7',
          }),
        ]),
      );
      // Nada de dados internos na resposta.
      expect(resposta.sessoes[0]).not.toHaveProperty('userId');
    });

    it('histórico paginado, do mais recente para o mais antigo', async () => {
      await falha.registrar(ASSOCIADO.cpf, ANDROID);
      const sid = await entrar(ANDROID);
      await encerrar.logout(ASSOCIADO.id, sid, ANDROID);

      const pagina1 = await consultar.historico(ASSOCIADO.id, 1, 2);
      expect(pagina1).toMatchObject({ pagina: 1, porPagina: 2, total: 3 });
      expect(pagina1.itens.map((e) => e.tipo)).toEqual(['LOGOUT', 'LOGIN']);

      const pagina2 = await consultar.historico(ASSOCIADO.id, 2, 2);
      expect(pagina2.itens.map((e) => e.tipo)).toEqual(['LOGIN_FALHOU']);
    });
  });

  describe('troca de senha', () => {
    it('o próprio associado: cai o outro aparelho, o atual segue valendo', async () => {
      const android = await entrar(ANDROID);
      const iphone = await entrar(IPHONE);
      await verificar.verificar(iphone, {
        userId: ASSOCIADO.id,
        base: 'MAIS_PRIME',
      });

      await expect(
        encerrar.aposTrocaDeSenha(
          ASSOCIADO.id,
          { userId: ASSOCIADO.id, sessaoId: android },
          ANDROID,
        ),
      ).resolves.toEqual({ encerradas: 1 });

      await expect(
        verificar.verificar(android, {
          userId: ASSOCIADO.id,
          base: 'MAIS_PRIME',
        }),
      ).resolves.toBeUndefined();
      await expect(
        verificar.verificar(iphone, {
          userId: ASSOCIADO.id,
          base: 'MAIS_PRIME',
        }),
      ).rejects.toThrow(MSG_SESSAO_ENCERRADA);
      expect(banco.eventos.at(-1)).toMatchObject({
        tipo: 'SESSAO_ENCERRADA',
        motivo: 'SENHA_ALTERADA',
        ator: 'associado:7',
        sessaoId: iphone,
        ipAddress: '200.1.2.3',
      });
    });

    it('painel: caem todas', async () => {
      await entrar(ANDROID);
      await entrar(IPHONE);

      await expect(
        encerrar.aposTrocaDeSenha(
          ASSOCIADO.id,
          { userId: 3, adminRole: 'ADMIN' },
          { ip: '10.1.1.1' },
        ),
      ).resolves.toEqual({ encerradas: 2 });
      expect((await consultar.sessoesAtivas(ASSOCIADO.id)).total).toBe(0);
      expect(banco.eventos.at(-1)).toMatchObject({
        motivo: 'SENHA_REDEFINIDA_POR_ADMIN',
        ator: 'painel:3',
      });
    });

    it('sem sessões registradas (só tokens antigos): nada a fazer', async () => {
      await expect(
        encerrar.aposTrocaDeSenha(ASSOCIADO.id, { userId: ASSOCIADO.id }, {}),
      ).resolves.toEqual({ encerradas: 0 });
      expect(banco.eventos).toEqual([]);
    });
  });
});
