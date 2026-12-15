import { Processor } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { FilaDeMortosService } from 'src/queue/fila-de-mortos.service';
import { WEBHOOK_LOGICA_QUEUE } from 'src/queue/filas';
import { ProcessadorBase } from 'src/queue/processador-base';
import {
  EntregaDoWebhookLogica,
  ProcessarWebhookLogicaService,
} from 'src/rastreamento/services/processar-webhook-logica.service';

/** Trabalho quase todo de espera de I/O (banco e fila de push). */
export const CONCORRENCIA_DO_WEBHOOK_LOGICA = 4;

/**
 * Consome a fila do webhook da Lógica (alertas de ignição). Fila e processor
 * próprios: o `WebhookProcessor` trata TODO job da `WEBHOOK_QUEUE` como
 * evento da M7, e aquele fluxo não muda.
 *
 * Só delega: nenhum `catch` aqui (ver `ProcessadorBase`).
 */
@Processor(WEBHOOK_LOGICA_QUEUE, {
  concurrency: CONCORRENCIA_DO_WEBHOOK_LOGICA,
})
export class WebhookLogicaProcessor extends ProcessadorBase<
  EntregaDoWebhookLogica,
  unknown
> {
  protected readonly logger = new Logger(WebhookLogicaProcessor.name);

  constructor(
    private readonly processarWebhook: ProcessarWebhookLogicaService,
    filaDeMortos: FilaDeMortosService,
  ) {
    super(filaDeMortos);
  }

  protected executar(job: Job<EntregaDoWebhookLogica>): Promise<unknown> {
    return this.processarWebhook.executar({
      payload: job.data.payload,
      recebidoEm: job.data.recebidoEm,
    });
  }
}
