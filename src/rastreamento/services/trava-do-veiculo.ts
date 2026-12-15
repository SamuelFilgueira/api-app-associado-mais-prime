import { Logger } from '@nestjs/common';
import { TravaService } from 'src/infra/redis/trava.service';
import { DomainError, InfraError } from 'src/shared/erros/erros';

/** Trava curta por chassi; é renovada enquanto o comando roda. */
const TTL_DA_TRAVA_MS = 10_000;
/** Quanto esperar por outro comando do mesmo veículo antes de desistir. */
const ESPERA_DA_TRAVA_MS = 20_000;
const INTERVALO_DA_ESPERA_MS = 200;

const esperar = (ms: number) =>
  new Promise<void>((resolver) => setTimeout(resolver, ms));

/**
 * Chave da trava de comando do veículo. É a MESMA dos comandos da M7
 * (`ComandosVeiculoService`): âncora, alerta pela M7 e alerta pela Lógica
 * gravam o mesmo `UserVehicle`, então disputam a mesma trava.
 */
export function chaveDaTravaDoVeiculo(chassi: string): string {
  return `rastreamento:comando:${String(chassi ?? '')
    .trim()
    .toUpperCase()}`;
}

/**
 * Um comando por vez por chassi, com o mesmo comportamento dos comandos da
 * M7:
 * - outro comando em andamento: espera até 20 s e, se não liberar, 409;
 * - Redis fora: o comando roda sem a trava (recusar por causa do Redis
 *   seria pior que a corrida).
 */
export async function sobTravaDoVeiculo<T>(
  trava: TravaService,
  logger: Logger,
  chassi: string,
  fn: () => Promise<T>,
): Promise<T> {
  const chave = chaveDaTravaDoVeiculo(chassi);
  const prazo = Date.now() + ESPERA_DA_TRAVA_MS;

  for (;;) {
    let iniciou = false;
    try {
      const resultado = await trava.tentar(chave, TTL_DA_TRAVA_MS, () => {
        iniciou = true;
        return fn();
      });
      if (resultado.executou) return resultado.valor;
    } catch (erro) {
      if (iniciou || !(erro instanceof InfraError)) throw erro;
      logger.warn(
        `Trava de comando indisponível (Redis); comando do chassi ${chassi} segue sem exclusão.`,
      );
      return fn();
    }

    if (Date.now() >= prazo) {
      throw new DomainError(
        'RASTREAMENTO_COMANDO_EM_ANDAMENTO',
        'Outro comando para este veículo está em andamento. Tente novamente em instantes.',
        { status: 409 },
      );
    }
    await esperar(INTERVALO_DA_ESPERA_MS);
  }
}
