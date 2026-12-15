import {
  BLOQUEIO_LOGIN_APP,
  BLOQUEIO_PRIMEIRO_ACESSO,
  esperaPorExtenso,
} from 'src/infra/rate-limit/rate-limit.mensagens';

describe('mensagens de bloqueio por conta', () => {
  it.each([
    [0, '1 segundo'],
    [1, '1 segundo'],
    [45, '45 segundos'],
    [59.2, '1 minuto'],
    [60, '1 minuto'],
    [61, '2 minutos'],
    [2180, '37 minutos'],
    [3600, '1 hora'],
    [3601, '1 hora e 1 minuto'],
    [5400, '1 hora e 30 minutos'],
    [7200, '2 horas'],
  ])('espera de %s s → "%s" (sempre para cima)', (segundos, texto) => {
    expect(esperaPorExtenso(segundos)).toBe(texto);
  });

  it('login do app: tentativas, espera e suporte', () => {
    expect(
      BLOQUEIO_LOGIN_APP.mensagem({ limite: 20, espera: '37 minutos' }),
    ).toBe(
      'Após 20 tentativas incorretas, seu acesso foi bloqueado temporariamente. ' +
        'Tente novamente em 37 minutos. ' +
        'Para redefinir a senha agora, entre em contato com o suporte.',
    );
  });

  it('primeiro acesso: espera ou suporte', () => {
    expect(
      BLOQUEIO_PRIMEIRO_ACESSO.mensagem({ limite: 5, espera: '1 hora' }),
    ).toBe(
      'Você já tentou o primeiro acesso 5 vezes. ' +
        'Tente novamente em 1 hora ou entre em contato com o suporte.',
    );
  });
});
