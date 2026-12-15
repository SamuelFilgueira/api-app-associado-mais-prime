import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import type { BaseOrigin as BaseOriginType } from 'src/config/tenant.config';
import {
  UsuarioAutenticado,
  ehTokenDoPainel,
} from 'src/infra/auth/usuario-autenticado';
import { BaseOrigin } from 'src/infra/decorators/base-origin.decorator';
import { JwtAuthGuard } from 'src/infra/guards/jwt-auth.guard';
import { LimiteDeTaxa } from 'src/infra/rate-limit/limite-de-taxa.decorator';
import { WEBHOOK_LOGICA_QUEUE } from 'src/queue/filas';
import { ProdutorDeFilas } from 'src/queue/produtor-de-filas.service';
import {
  extrairEventosLogica,
  idDoJobDaEntregaLogica,
} from 'src/rastreamento/domain/evento-logica';
import { IgnicaoLogicaDto } from 'src/rastreamento/dto/ignicao-logica.dto';
import { LogicaWebhookGuard } from 'src/rastreamento/guards/logica-webhook.guard';
import {
  ComandoIgnicaoLogicaService,
  EstadoDoAlertaDeIgnicao,
} from 'src/rastreamento/services/comando-ignicao-logica.service';
import type { AutorDoComando } from 'src/rastreamento/services/comandos-veiculo.service';
import {
  EntregaDoWebhookLogica,
  JOB_EVENTO_LOGICA,
} from 'src/rastreamento/services/processar-webhook-logica.service';

/**
 * Associado que fez a chamada: serve para preferir o vínculo dele com o
 * chassi e para a auditoria — NÃO para recusar (o rastreamento não checa
 * posse do veículo). Token do painel não identifica um associado.
 */
function autorDaRequisicao(req: Request): AutorDoComando {
  const user = (req as Request & { user?: UsuarioAutenticado }).user;
  const id = Number(user?.userId);
  const idValido = Number.isInteger(id) ? id : null;
  return ehTokenDoPainel(user)
    ? { userId: null, painelUserId: idValido }
    : { userId: idValido };
}

/**
 * Alerta de ignição dos veículos rastreados pela Lógica Soluções: o webhook
 * que recebe os eventos e as duas rotas do app (ligar/desligar e consultar).
 *
 * Controller à parte de propósito: o `RastreamentoController`, com o webhook
 * e os comandos da M7, não foi alterado. As respostas das rotas do app não
 * dizem qual provedor atende o veículo.
 */
@Controller('rastreamento')
export class RastreamentoLogicaController {
  constructor(
    private readonly produtor: ProdutorDeFilas,
    private readonly comando: ComandoIgnicaoLogicaService,
  ) {}

  /**
   * Webhook dos alertas personalizados da Lógica (ignição ligada e
   * desligada). Responde na hora; gravação e push ficam com o job.
   *
   * O corpo entra inteiro, sem DTO, para ser gravado como veio — e nunca vai
   * para o log: tem CPF, nome e telefone do cliente. O payload não traz data
   * nem id do evento, então o instante da chegada é carimbado aqui.
   */
  @UseGuards(LogicaWebhookGuard)
  @LimiteDeTaxa('nenhuma')
  @HttpCode(200)
  @Post('webhook-logica')
  async webhookLogica(@Body() payload: unknown) {
    const recebidoEm = Date.now();
    const job = await this.produtor.enfileirar<EntregaDoWebhookLogica>(
      WEBHOOK_LOGICA_QUEUE,
      JOB_EVENTO_LOGICA,
      { payload, recebidoEm },
      {
        jobId: idDoJobDaEntregaLogica(
          extrairEventosLogica(payload, recebidoEm),
          recebidoEm,
        ),
      },
    );
    return { queued: true, jobId: job.id };
  }

  @UseGuards(JwtAuthGuard)
  @LimiteDeTaxa('comando')
  @Post('ignicao-logica')
  ignicaoLogica(
    @Body() body: IgnicaoLogicaDto,
    @BaseOrigin() baseOrigin: BaseOriginType,
    @Req() req: Request,
  ): Promise<EstadoDoAlertaDeIgnicao> {
    return this.comando.ignicao(
      body.chassi,
      body.evt_ign,
      baseOrigin,
      autorDaRequisicao(req),
    );
  }

  // Exige só autenticação; sem checagem de posse, como nas demais rotas de
  // rastreamento.
  @UseGuards(JwtAuthGuard)
  @Get('ignicao-logica-status')
  ignicaoLogicaStatus(
    @Query('chassi') chassi: string,
    @Req() req: Request,
  ): Promise<EstadoDoAlertaDeIgnicao> {
    return this.comando.status(chassi, autorDaRequisicao(req));
  }
}
