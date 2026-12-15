import {
  chavesDoIdentificador,
  normalizarIdentificador,
} from 'src/infra/rate-limit/rate-limit.chaves';

describe('chaves do limite de requisições', () => {
  it('login: as duas janelas por CPF, sem a janela por IP', () => {
    expect(chavesDoIdentificador('autenticacao', '11122233344')).toEqual([
      'rl:-:autenticacao:0:id:11122233344',
      'rl:-:autenticacao:1:id:11122233344',
    ]);
  });

  it('CPF com máscara cai nas mesmas chaves', () => {
    expect(chavesDoIdentificador('autenticacao', '111.222.333-44')).toEqual(
      chavesDoIdentificador('autenticacao', '11122233344'),
    );
  });

  it('sem identificador aproveitável não há chave', () => {
    expect(chavesDoIdentificador('autenticacao', '')).toEqual([]);
    expect(chavesDoIdentificador('autenticacao', null)).toEqual([]);
    expect(chavesDoIdentificador('autenticacao', '---')).toEqual([]);
  });

  it('política sem identificador (por usuário) não tem chave de conta', () => {
    expect(chavesDoIdentificador('leitura', '11122233344')).toEqual([]);
  });

  it('identificador de texto: minúsculas e só o conjunto seguro', () => {
    expect(normalizarIdentificador(' Dev@MaisPrime.org.br ', {})).toBe(
      'dev@maisprime.org.br',
    );
    expect(normalizarIdentificador({ cpf: '1' }, { digitos: true })).toBeNull();
  });
});
