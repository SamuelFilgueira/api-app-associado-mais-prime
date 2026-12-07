import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  ParseIntPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from 'src/infra/guards/jwt-auth.guard';
import { AdminRoleGuard } from 'src/infra/guards/admin-role.guard';
import { ProdutorDeFilas } from 'src/queue/produtor-de-filas.service';
import { BOLETO_NOTIFICACAO_QUEUE } from 'src/queue/queue.module';
import { parseDateBR } from 'src/shared/date.util';
import { BoletoNotificacaoConfigService } from 'src/boleto-notificacao/config/boleto-notificacao.config';
import { mascararCpf } from 'src/boleto-notificacao/helpers/ciclo-cobranca.helper';
import {
  BoletoNotificacaoService,
  JOB_EXECUTAR_ROTINA,
} from 'src/boleto-notificacao/services/boleto-notificacao.service';
import { BoletoNotificacaoConsultaService } from 'src/boleto-notificacao/services/boleto-notificacao-consulta.service';
import { BoletoNotificacaoReceiptsService } from 'src/boleto-notificacao/services/boleto-notificacao-receipts.service';
import { BoletoNotificacaoSchedulerService } from 'src/boleto-notificacao/services/boleto-notificacao-scheduler.service';
import { ExecutarRotinaDto } from 'src/boleto-notificacao/dto/executar-rotina.dto';

/**
 * Endpoints administrativos da rotina de notificações de boleto.
 * Acesso restrito a usuários com role ADMIN.
 */
@Controller('boleto-notificacao/admin')
@UseGuards(JwtAuthGuard, AdminRoleGuard)
export class BoletoNotificacaoAdminController {
  constructor(
    private readonly consultaService: BoletoNotificacaoConsultaService,
    private readonly configService: BoletoNotificacaoConfigService,
    private readonly notificacaoService: BoletoNotificacaoService,
    private readonly receiptsService: BoletoNotificacaoReceiptsService,
    private readonly schedulerService: BoletoNotificacaoSchedulerService,
    private readonly produtor: ProdutorDeFilas,
  ) {}

  /** Configuração efetiva da régua + estado do agendamento. */
  @Get('config')
  async getConfig() {
    const config = this.configService.get();
    const agendamento = await this.schedulerService.statusAgendamento();
    return {
      ...config,
      sgaMockFile: config.sgaMockFile ?? null,
      agendamento,
    };
  }

  /** Datas-alvo e gatilhos para uma data de referência (default: hoje). */
  @Get('simular-datas')
  simularDatas(@Query('dataReferencia') dataReferencia?: string) {
    const data = this.parseDataReferencia(dataReferencia);
    return {
      dataReferencia: dataReferencia ?? 'hoje',
      momentos: this.notificacaoService.simularDatas(data),
    };
  }

  /**
   * Dispara a rotina manualmente. `sync=true` executa inline e devolve o
   * resultado (ideal para dev/homologação); caso contrário enfileira no BullMQ.
   *
   * Só uma execução por base e data: com `sync=true`, se a régua pedida já
   * está rodando, a resposta é 409 `REGUA_EM_EXECUCAO`. Enfileirada, a
   * segunda execução conclui sem fazer nada (o job registra em log).
   */
  @Post('executar')
  @HttpCode(HttpStatus.OK)
  async executar(@Body() dto: ExecutarRotinaDto) {
    const dataReferencia = this.parseDataReferencia(dto.dataReferencia);
    this.exigirEtapasDaRegua(dto.tipos);

    if (dto.sync) {
      const resultados = await this.notificacaoService.executarManual({
        origem: 'MANUAL',
        dataReferencia,
        tenants: dto.tenants,
        tipos: dto.tipos,
        dryRun: dto.dryRun === true,
      });
      return { executadoEm: 'sync', resultados };
    }

    // Sem base: a rotina percorre todos os tenants pedidos (`tenants`).
    // Tentativas, backoff e retenção vêm do padrão da fila (`filas.ts`).
    const job = await this.produtor.enfileirar(
      BOLETO_NOTIFICACAO_QUEUE,
      JOB_EXECUTAR_ROTINA,
      {
        origem: 'MANUAL',
        dataReferencia: dto.dataReferencia,
        tenants: dto.tenants,
        tipos: dto.tipos,
        dryRun: dto.dryRun === true,
      },
    );

    return {
      executadoEm: 'queue',
      jobId: job.id,
      queue: BOLETO_NOTIFICACAO_QUEUE,
    };
  }

  /** Execuções recentes com métricas de cobertura. */
  @Get('execucoes')
  async listarExecucoes(
    @Query('limit') limit?: string,
    @Query('tenant') tenant?: string,
  ) {
    const execucoes = await this.consultaService.listarExecucoes(tenant, limit);
    return { total: execucoes.length, execucoes };
  }

  /** Detalhe de uma execução + resumo de logs por status. */
  @Get('execucoes/:id')
  async detalheExecucao(@Param('id', ParseIntPipe) id: number) {
    const execucao = await this.consultaService.buscarExecucao(id);
    if (!execucao)
      throw new NotFoundException(`Execução #${id} não encontrada`);

    const porStatus = await this.consultaService.contarLogsPorStatus(id);

    return {
      execucao,
      logsPorStatus: Object.fromEntries(
        porStatus.map((p) => [p.statusEnvio, p._count._all]),
      ),
    };
  }

  /** Logs de disparo de uma execução (CPF mascarado). */
  @Get('execucoes/:id/logs')
  async logsExecucao(
    @Param('id', ParseIntPipe) id: number,
    @Query('status') status?: string,
    @Query('limit') limit?: string,
  ) {
    const logs = await this.consultaService.listarLogs(id, status, limit);
    return {
      total: logs.length,
      logs: logs.map((log) => ({
        ...log,
        cpf: mascararCpf(log.cpf),
        expoPushToken: log.expoPushToken
          ? `${log.expoPushToken.slice(0, 18)}...`
          : null,
      })),
    };
  }

  /** Força a verificação de receipts de uma execução (sem esperar o job). */
  @Post('execucoes/:id/verificar-receipts')
  @HttpCode(HttpStatus.OK)
  async verificarReceipts(@Param('id', ParseIntPipe) id: number) {
    return this.receiptsService.verificarExecucao(id);
  }

  /** Re-sincroniza o agendamento no Redis com a configuração atual. */
  @Post('agendamento/sincronizar')
  @HttpCode(HttpStatus.OK)
  async sincronizarAgendamento() {
    await this.schedulerService.sincronizarAgendamento();
    return this.schedulerService.statusAgendamento();
  }

  /** As etapas pedidas têm de existir na régua configurada neste deploy. */
  private exigirEtapasDaRegua(tipos?: string[]): void {
    const { etapas } = this.configService.get();
    const invalidas = (tipos ?? []).filter((tipo) => !etapas.includes(tipo));
    if (invalidas.length > 0) {
      throw new BadRequestException(
        `tipos inválidos: ${invalidas.join(', ')} (etapas da régua: ${etapas.join(', ')})`,
      );
    }
  }

  private parseDataReferencia(valor?: string): Date {
    if (!valor) return new Date();
    const data = parseDateBR(valor);
    if (!data) {
      throw new BadRequestException(
        `dataReferencia inválida: "${valor}" (esperado dd/mm/yyyy)`,
      );
    }
    return data;
  }
}
