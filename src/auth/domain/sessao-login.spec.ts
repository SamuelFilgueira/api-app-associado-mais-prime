import {
  VALIDADE_TOKEN_APP_DIAS,
  descreverAtor,
  expiracaoDaSessao,
  normalizarDispositivo,
  normalizarIp,
  normalizarUserAgent,
  paginar,
  revogacaoNaTrocaDeSenha,
  plataformaPeloUserAgent,
  sessaoEstaAtiva,
  textoOpcional,
} from 'src/auth/domain/sessao-login';

describe('domínio — sessão de login', () => {
  describe('textoOpcional', () => {
    it('apara, corta no tamanho da coluna e troca caracteres de controle', () => {
      expect(textoOpcional('  iPhone 15  ', 100)).toBe('iPhone 15');
      expect(textoOpcional('a'.repeat(150), 100)).toHaveLength(100);
      expect(textoOpcional('linha1\nlinha2\u0000', 100)).toBe('linha1 linha2');
    });

    it('número vira texto; objeto, lista, vazio e nulo viram null', () => {
      expect(textoOpcional(18.1, 40)).toBe('18.1');
      expect(textoOpcional({ a: 1 }, 40)).toBeNull();
      expect(textoOpcional(['x'], 40)).toBeNull();
      expect(textoOpcional('   ', 40)).toBeNull();
      expect(textoOpcional(undefined, 40)).toBeNull();
      expect(textoOpcional(Number.NaN, 40)).toBeNull();
    });
  });

  describe('plataformaPeloUserAgent', () => {
    it.each([
      ['okhttp/4.12.0', 'ANDROID'],
      ['Dalvik/2.1.0 (Linux; U; Android 14; SM-A546E)', 'ANDROID'],
      ['AppAssociado/42 CFNetwork/1494.0.7 Darwin/23.4.0', 'IOS'],
      ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X)', 'IOS'],
      ['Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'WEB'],
      ['curl/8.0', 'DESCONHECIDA'],
      [undefined, 'DESCONHECIDA'],
    ])('%s → %s', (ua, esperado) => {
      expect(plataformaPeloUserAgent(ua)).toBe(esperado);
    });
  });

  describe('normalizarDispositivo', () => {
    it('usa o que o app informou e a plataforma declarada vence o User-Agent', () => {
      expect(
        normalizarDispositivo(
          {
            id: 'b6f1c7a2-0000-4000-8000-000000000001',
            nome: 'Celular da Maria',
            modelo: 'iPhone 15',
            fabricante: 'Apple',
            plataforma: 'iOS',
            versaoSistema: '18.1',
            versaoApp: '2.4.0',
          },
          'okhttp/4.12.0',
        ),
      ).toEqual({
        dispositivoId: 'b6f1c7a2-0000-4000-8000-000000000001',
        nome: 'Celular da Maria',
        modelo: 'iPhone 15',
        fabricante: 'Apple',
        plataforma: 'IOS',
        versaoSistema: '18.1',
        versaoApp: '2.4.0',
      });
    });

    it('sem dispositivo (app antigo) deduz a plataforma pelo User-Agent', () => {
      expect(normalizarDispositivo(undefined, 'okhttp/4.12.0')).toEqual({
        dispositivoId: null,
        nome: null,
        modelo: null,
        fabricante: null,
        plataforma: 'ANDROID',
        versaoSistema: null,
        versaoApp: null,
      });
    });

    it('valor que não é objeto, ou plataforma desconhecida, não quebra', () => {
      expect(normalizarDispositivo('texto' as never, null).plataforma).toBe(
        'DESCONHECIDA',
      );
      expect(
        normalizarDispositivo(['x'] as never, null).dispositivoId,
      ).toBeNull();
      expect(
        normalizarDispositivo({ plataforma: 'symbian' }, 'okhttp/4').plataforma,
      ).toBe('ANDROID');
    });
  });

  it('normalizarIp tira o prefixo IPv4-mapeado e corta em 45', () => {
    expect(normalizarIp('::ffff:200.10.20.30')).toBe('200.10.20.30');
    expect(normalizarIp(undefined)).toBeNull();
    expect(normalizarIp('x'.repeat(60))).toHaveLength(45);
  });

  it('normalizarUserAgent corta em 500', () => {
    expect(normalizarUserAgent('u'.repeat(800))).toHaveLength(500);
    expect(normalizarUserAgent('')).toBeNull();
  });

  it('a sessão expira junto com o token (300 dias)', () => {
    const criada = new Date('2026-12-01T12:00:00Z');
    expect(VALIDADE_TOKEN_APP_DIAS).toBe(300);
    expect(expiracaoDaSessao(criada).toISOString()).toBe(
      '2027-09-27T12:00:00.000Z',
    );
  });

  describe('sessaoEstaAtiva', () => {
    const agora = new Date('2026-12-01T12:00:00Z');
    const depois = new Date('2026-12-02T12:00:00Z');
    const antes = new Date('2026-11-30T12:00:00Z');

    it('aberta e dentro do prazo → ativa', () => {
      expect(
        sessaoEstaAtiva(
          { userId: 1, encerradaEm: null, expiraEm: depois },
          agora,
        ),
      ).toBe(true);
    });

    it('encerrada ou vencida → inativa', () => {
      expect(
        sessaoEstaAtiva(
          { userId: 1, encerradaEm: antes, expiraEm: depois },
          agora,
        ),
      ).toBe(false);
      expect(
        sessaoEstaAtiva(
          { userId: 1, encerradaEm: null, expiraEm: antes },
          agora,
        ),
      ).toBe(false);
      expect(
        sessaoEstaAtiva(
          { userId: 1, encerradaEm: null, expiraEm: agora },
          agora,
        ),
      ).toBe(false);
    });
  });

  it('descreverAtor', () => {
    expect(descreverAtor({ tipo: 'associado', id: 7 })).toBe('associado:7');
    expect(descreverAtor({ tipo: 'painel', id: 3 })).toBe('painel:3');
    expect(descreverAtor({ tipo: 'admin-app', id: 9 })).toBe('admin-app:9');
  });

  describe('paginar', () => {
    it('padrão: página 1 com 20 itens', () => {
      expect(paginar(undefined, undefined)).toEqual({
        pagina: 1,
        porPagina: 20,
        pular: 0,
      });
    });

    it('limita a 100 por página e não aceita página menor que 1', () => {
      expect(paginar('3', '500')).toEqual({
        pagina: 3,
        porPagina: 100,
        pular: 200,
      });
      expect(paginar('-2', '0')).toEqual({
        pagina: 1,
        porPagina: 20,
        pular: 0,
      });
      expect(paginar('abc', '10')).toEqual({
        pagina: 1,
        porPagina: 10,
        pular: 0,
      });
    });
  });

  describe('revogacaoNaTrocaDeSenha', () => {
    it('o próprio associado mantém a sessão do aparelho que trocou', () => {
      expect(
        revogacaoNaTrocaDeSenha(7, { userId: 7, sessaoId: 'atual' }),
      ).toEqual({
        manter: 'atual',
        motivo: 'SENHA_ALTERADA',
        ator: 'associado:7',
      });
      // `sub` do JWT pode chegar como texto.
      expect(revogacaoNaTrocaDeSenha(7, { userId: '7' }).motivo).toBe(
        'SENHA_ALTERADA',
      );
    });

    it('token antigo do próprio associado (sem `sid`): derruba todas as registradas', () => {
      expect(revogacaoNaTrocaDeSenha(7, { userId: 7 })).toEqual({
        manter: null,
        motivo: 'SENHA_ALTERADA',
        ator: 'associado:7',
      });
    });

    it('painel derruba todas, mesmo com id igual ao do associado', () => {
      expect(
        revogacaoNaTrocaDeSenha(7, {
          userId: 7,
          adminRole: 'ADMIN',
          sessaoId: 'x',
        }),
      ).toEqual({
        manter: null,
        motivo: 'SENHA_REDEFINIDA_POR_ADMIN',
        ator: 'painel:7',
      });
    });

    it('ADMIN legado do app trocando a senha de outro derruba todas', () => {
      expect(
        revogacaoNaTrocaDeSenha(7, { userId: 50, sessaoId: 'do-admin' }),
      ).toEqual({
        manter: null,
        motivo: 'SENHA_REDEFINIDA_POR_ADMIN',
        ator: 'admin-app:50',
      });
    });

    it('sem ator: derruba todas', () => {
      expect(revogacaoNaTrocaDeSenha(7, undefined)).toEqual({
        manter: null,
        motivo: 'SENHA_REDEFINIDA_POR_ADMIN',
        ator: 'sistema',
      });
    });
  });
});
