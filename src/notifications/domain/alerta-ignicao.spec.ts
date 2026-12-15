import { montarAlertaDeIgnicao } from 'src/notifications/domain/alerta-ignicao';
import { montarAlertaDeVeiculo } from 'src/notifications/domain/alerta-veiculo';

describe('alerta-ignicao', () => {
  const veiculo = { chassi: '9BWZZZ377VT004251', plate: 'ABC1D23' };

  it('"ligada" é o mesmo alerta do webhook da M7', () => {
    expect(montarAlertaDeIgnicao('ligada', veiculo)).toEqual(
      montarAlertaDeVeiculo('ignicao_ligada', veiculo),
    );
  });

  it('"desligada" segue o formato, com ignition off', () => {
    expect(montarAlertaDeIgnicao('desligada', veiculo)).toEqual({
      title: 'Ignição Desligada 🔑',
      body: 'A ignição do seu veículo (placa ABC1D23) foi desligada.',
      data: {
        chassi: '9BWZZZ377VT004251',
        plate: 'ABC1D23',
        ignition: 'off',
        eventType: 'ignition_off',
      },
    });
  });

  it('sem placa, o veículo é citado pelo chassi', () => {
    const alerta = montarAlertaDeIgnicao('desligada', {
      chassi: '9BWZZZ377VT004251',
      plate: null,
    });

    expect(alerta.body).toBe(
      'A ignição do seu veículo (chassi 9BWZZZ377VT004251) foi desligada.',
    );
    expect(alerta.data.plate).toBeUndefined();
  });
});
