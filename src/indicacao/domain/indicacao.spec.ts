import {
  ALFABETO_DO_CODIGO,
  ehOrigemDaIndicacao,
  gerarCodigoDeIndicacao,
  interpretarBusca,
  lerFiltroDeCodigo,
  montarLinkDeIndicacao,
  normalizarCodigoDeIndicacao,
  normalizarEmail,
  normalizarIndicado,
  normalizarNome,
  normalizarPlaca,
  normalizarTelefone,
  paginar,
  primeiroNome,
} from 'src/indicacao/domain/indicacao';
import { DomainError } from 'src/shared/erros/erros';

function erroDe(fn: () => unknown): DomainError {
  try {
    fn();
  } catch (erro) {
    return erro as DomainError;
  }
  throw new Error('era esperado um erro');
}

describe('Indicação — regra pura', () => {
  describe('código de indicação', () => {
    it('tem 8 caracteres do alfabeto, na ordem do sorteio', () => {
      const sorteios = [0, 30, 1, 29, 2, 28, 3, 27];
      let i = 0;
      const codigo = gerarCodigoDeIndicacao((limite) => {
        expect(limite).toBe(ALFABETO_DO_CODIGO.length);
        return sorteios[i++];
      });
      expect(codigo).toBe('2Z3Y4X5W');
    });

    it('o alfabeto não tem os caracteres que se confundem', () => {
      expect(ALFABETO_DO_CODIGO).toHaveLength(31);
      expect(ALFABETO_DO_CODIGO).not.toMatch(/[01ILO]/);
      expect(new Set(ALFABETO_DO_CODIGO).size).toBe(31);
    });

    it('todo código gerado é aceito na leitura', () => {
      for (let n = 0; n < 200; n++) {
        const codigo = gerarCodigoDeIndicacao((limite) =>
          Math.floor(Math.random() * limite),
        );
        expect(normalizarCodigoDeIndicacao(codigo)).toBe(codigo);
      }
    });

    it.each([
      ['K7M2QX9D', 'K7M2QX9D'],
      ['k7m2qx9d', 'K7M2QX9D'],
      [' K7M2-QX9D ', 'K7M2QX9D'],
    ])('lê %p como %s', (entrada, esperado) => {
      expect(normalizarCodigoDeIndicacao(entrada)).toBe(esperado);
    });

    it.each([
      '',
      '123', // id de conta não é código
      '12345678', // tem 1
      'K7M2QX9', // curto
      'K7M2QX9DD', // longo
      'K7M2QX9O', // letra fora do alfabeto
      'K7M2QX9!',
      null,
      undefined,
      {},
    ])('%p não é código', (valor) => {
      expect(normalizarCodigoDeIndicacao(valor)).toBeNull();
    });
  });

  describe('nome', () => {
    it('tira espaços das pontas e os repetidos', () => {
      expect(normalizarNome('  Maria   da  Silva ')).toBe('Maria da Silva');
    });

    it.each(['', '  ', 'Jo', '123', null, undefined, {}])(
      'recusa %p',
      (valor) => {
        const erro = erroDe(() => normalizarNome(valor));
        expect(erro).toBeInstanceOf(DomainError);
        expect(erro.code).toBe('INDICACAO_NOME_INVALIDO');
        expect(erro.status).toBe(422);
        expect(erro.detalhes).toEqual({ campo: 'nome' });
      },
    );

    it('recusa nome acima de 150 caracteres', () => {
      expect(erroDe(() => normalizarNome('a'.repeat(151))).code).toBe(
        'INDICACAO_NOME_INVALIDO',
      );
      expect(normalizarNome('a'.repeat(150))).toHaveLength(150);
    });
  });

  describe('telefone', () => {
    it.each([
      ['(21) 99999-0000', '21999990000'],
      ['21 3333-4444', '2133334444'],
      ['+55 (51) 98888-7777', '51988887777'],
      ['5521999990000', '21999990000'],
      [21999990000, '21999990000'],
    ])('%p → %s', (entrada, esperado) => {
      expect(normalizarTelefone(entrada)).toBe(esperado);
    });

    it.each([
      '',
      '999990000', // sem DDD
      '0199999000', // DDD começando em zero
      '21899990000', // 11 dígitos sem o 9
      '219999900001', // dígito a mais
      'abc',
    ])('recusa %p', (valor) => {
      const erro = erroDe(() => normalizarTelefone(valor));
      expect(erro.code).toBe('INDICACAO_TELEFONE_INVALIDO');
      expect(erro.detalhes).toEqual({ campo: 'telefone' });
    });
  });

  describe('placa', () => {
    it.each([
      ['abc-1234', 'ABC1234'],
      ['ABC1D23', 'ABC1D23'],
      [' abc 1d23 ', 'ABC1D23'],
    ])('%p → %s', (entrada, esperado) => {
      expect(normalizarPlaca(entrada)).toBe(esperado);
    });

    it.each([
      '',
      '   ',
      null,
      undefined,
      'ABC123',
      'ABCD123',
      '1234ABC',
      'ABC12345',
      'AB1C234',
    ])('recusa %p (a placa é obrigatória)', (valor) => {
      const erro = erroDe(() => normalizarPlaca(valor));
      expect(erro.code).toBe('INDICACAO_PLACA_INVALIDO');
      expect(erro.detalhes).toEqual({ campo: 'placa' });
    });
  });

  describe('e-mail', () => {
    it('normaliza para minúsculas', () => {
      expect(normalizarEmail('  Maria@Exemplo.COM ')).toBe('maria@exemplo.com');
    });

    it.each([
      '',
      null,
      undefined,
      'maria',
      'maria@',
      '@exemplo.com',
      'maria@exemplo',
      'a b@c.com',
    ])('recusa %p (o e-mail é obrigatório)', (valor) => {
      const erro = erroDe(() => normalizarEmail(valor));
      expect(erro.code).toBe('INDICACAO_EMAIL_INVALIDO');
      expect(erro.detalhes).toEqual({ campo: 'email' });
    });
  });

  describe('indicado completo', () => {
    const COMPLETO = {
      nome: ' João  Souza ',
      telefone: '(21) 98765-4321',
      placa: 'rio-2a18',
      email: 'JOAO@EXEMPLO.COM',
    };

    it('normaliza os quatro campos', () => {
      expect(normalizarIndicado(COMPLETO)).toEqual({
        nome: 'João Souza',
        telefone: '21987654321',
        placa: 'RIO2A18',
        email: 'joao@exemplo.com',
      });
    });

    it.each([
      ['nome', 'INDICACAO_NOME_INVALIDO'],
      ['telefone', 'INDICACAO_TELEFONE_INVALIDO'],
      ['placa', 'INDICACAO_PLACA_INVALIDO'],
      ['email', 'INDICACAO_EMAIL_INVALIDO'],
    ] as const)('sem %s → %s', (campo, codigo) => {
      const { [campo]: _fora, ...resto } = COMPLETO;
      expect(erroDe(() => normalizarIndicado(resto)).code).toBe(codigo);
      expect(
        erroDe(() => normalizarIndicado({ ...COMPLETO, [campo]: '  ' })).code,
      ).toBe(codigo);
    });
  });

  describe('primeiro nome', () => {
    it.each([
      ['MARIA DA SILVA', 'Maria'],
      ['  joão souza', 'João'],
      ['ÉRICA', 'Érica'],
      ['', ''],
      [null, ''],
    ])('%p → %p', (entrada, esperado) => {
      expect(primeiroNome(entrada)).toBe(esperado);
    });
  });

  describe('link de indicação', () => {
    it('leva o código do associado em `codigo`', () => {
      expect(
        montarLinkDeIndicacao('https://indique.exemplo.com.br', 'K7M2QX9D'),
      ).toBe('https://indique.exemplo.com.br/?codigo=K7M2QX9D');
    });

    it('preserva caminho e parâmetros da página', () => {
      expect(
        montarLinkDeIndicacao(
          'https://exemplo.com.br/indique/?utm=app',
          'K7M2QX9D',
        ),
      ).toBe('https://exemplo.com.br/indique/?utm=app&codigo=K7M2QX9D');
    });

    it.each([
      [undefined, 'K7M2QX9D'],
      ['', 'K7M2QX9D'],
      ['   ', 'K7M2QX9D'],
      ['não é url', 'K7M2QX9D'],
      ['ftp://exemplo.com', 'K7M2QX9D'],
      ['https://exemplo.com', ''],
      ['https://exemplo.com', '123'],
    ])('sem página válida ou código válido → null (%p, %p)', (url, codigo) => {
      expect(montarLinkDeIndicacao(url, codigo)).toBeNull();
    });
  });

  describe('busca do painel', () => {
    it('vazia → sem filtro', () => {
      expect(interpretarBusca('')).toBeNull();
      expect(interpretarBusca('   ')).toBeNull();
      expect(interpretarBusca(undefined)).toBeNull();
    });

    it('nome: procura só por texto', () => {
      expect(interpretarBusca('  Maria   da Silva ')).toEqual({
        texto: 'Maria da Silva',
        placa: null,
        telefone: null,
        cpf: null,
        codigo: null,
      });
    });

    it('placa completa ou parcial, com ou sem hífen', () => {
      expect(interpretarBusca('abc-1d23')?.placa).toBe('ABC1D23');
      expect(interpretarBusca('abc')?.placa).toBe('ABC');
      expect(interpretarBusca('abc1')?.telefone).toBeNull();
    });

    it('telefone com máscara vira dígitos; sem letra não é placa', () => {
      expect(interpretarBusca('(21) 99999-0000')).toEqual({
        texto: '(21) 99999-0000',
        placa: null,
        telefone: '21999990000',
        cpf: '21999990000',
        codigo: null,
      });
    });

    it('menos de 4 dígitos não procura telefone', () => {
      expect(interpretarBusca('123')?.telefone).toBeNull();
      expect(interpretarBusca('1234')?.telefone).toBe('1234');
    });

    it('CPF só com 11 dígitos', () => {
      expect(interpretarBusca('111.222.333-44')?.cpf).toBe('11122233344');
      expect(interpretarBusca('1112223334')?.cpf).toBeNull();
    });

    it('código de indicação completo, em qualquer caixa', () => {
      expect(interpretarBusca('k7m2qx9d')?.codigo).toBe('K7M2QX9D');
      expect(interpretarBusca('K7M2')?.codigo).toBeNull();
    });

    it('corta a busca em 100 caracteres', () => {
      expect(interpretarBusca('a'.repeat(300))?.texto).toHaveLength(100);
    });
  });

  describe('filtro de código do painel', () => {
    it.each([
      ['K7M2QX9D', 'K7M2QX9D'],
      ['k7m2', 'K7M2'],
      [' k7m2-qx9d ', 'K7M2QX9D'],
      ['K7M2QX9DZZZ', 'K7M2QX9D'],
    ])('%p → %s', (entrada, esperado) => {
      expect(lerFiltroDeCodigo(entrada)).toBe(esperado);
    });

    it.each(['', '  ', '--', null, undefined])('%p → sem filtro', (valor) => {
      expect(lerFiltroDeCodigo(valor)).toBeNull();
    });
  });

  describe('origem', () => {
    it('só APP e LINK', () => {
      expect(ehOrigemDaIndicacao('APP')).toBe(true);
      expect(ehOrigemDaIndicacao('LINK')).toBe(true);
      expect(ehOrigemDaIndicacao('link')).toBe(false);
      expect(ehOrigemDaIndicacao(undefined)).toBe(false);
    });
  });

  describe('paginação', () => {
    it('padrão: página 1, 20 por página', () => {
      expect(paginar()).toEqual({ pagina: 1, porPagina: 20, pular: 0 });
      expect(paginar('x', '-3')).toEqual({
        pagina: 1,
        porPagina: 20,
        pular: 0,
      });
    });

    it('calcula o deslocamento e limita a 100 por página', () => {
      expect(paginar('3', '10')).toEqual({
        pagina: 3,
        porPagina: 10,
        pular: 20,
      });
      expect(paginar(2, 500)).toEqual({
        pagina: 2,
        porPagina: 100,
        pular: 100,
      });
    });
  });
});
