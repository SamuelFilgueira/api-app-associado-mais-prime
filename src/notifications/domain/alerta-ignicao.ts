import {
  AlertaDeVeiculo,
  montarAlertaDeVeiculo,
} from 'src/notifications/domain/alerta-veiculo';

/**
 * Alerta de ignição cujo tipo já chega classificado por quem recebeu o
 * evento (webhook da Lógica). O webhook da M7 continua em `alerta-veiculo`,
 * que classifica pelo `tipoevento`.
 */
export type TipoDeAlertaDeIgnicao = 'ligada' | 'desligada';

/**
 * Texto e carga do push. "Ligada" é exatamente o alerta de sempre (o mesmo
 * de `montarAlertaDeVeiculo`); "desligada" segue o mesmo formato, com
 * `ignition: 'off'` — o app já reconhece os dois valores.
 */
export function montarAlertaDeIgnicao(
  tipo: TipoDeAlertaDeIgnicao,
  veiculo: { chassi: string; plate?: string | null },
): AlertaDeVeiculo {
  if (tipo === 'ligada') {
    return montarAlertaDeVeiculo('ignicao_ligada', veiculo);
  }

  const rotulo = veiculo.plate
    ? `placa ${veiculo.plate}`
    : `chassi ${veiculo.chassi}`;
  return {
    title: 'Ignição Desligada 🔑',
    body: `A ignição do seu veículo (${rotulo}) foi desligada.`,
    data: {
      chassi: veiculo.chassi,
      plate: veiculo.plate ?? undefined,
      ignition: 'off',
      eventType: 'ignition_off',
    },
  };
}
