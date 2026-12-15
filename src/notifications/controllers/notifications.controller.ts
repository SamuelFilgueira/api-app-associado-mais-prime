import {
  Body,
  Controller,
  Post,
  Get,
  Put,
  Patch,
  Param,
  Query,
  ParseIntPipe,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  Request,
  HttpCode,
  HttpStatus,
  ForbiddenException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { NotificationsService } from 'src/notifications/services/notifications.service';
import { TestNotificationDto } from 'src/notifications/dto/test-notification.dto';
import { JwtAuthGuard } from 'src/infra/guards/jwt-auth.guard';
import { SendMarketingNotificationDto } from 'src/notifications/dto/send-marketing-notification.dto';
import { ProdutorDeFilas } from 'src/queue/produtor-de-filas.service';
import { NOTIFICATION_QUEUE } from 'src/queue/queue.module';
import { AdminRoleGuard } from 'src/infra/guards/admin-role.guard';
import { RegisterExpoTokenDto } from 'src/notifications/dto/register-expo-token.dto';
import { AdminPanelRoleGuard } from 'src/infra/guards/admin-panel-role.guard';
import { AdminPanelRoles } from 'src/infra/decorators/admin-panel-roles.decorator';
import { AdminPanelRole } from 'src/infra/enums/admin-panel-role.enum';
import { ChaveDeIdempotencia } from 'src/infra/idempotencia/chave-de-idempotencia.decorator';
import { UpsertPopupDto } from 'src/notifications/dto/upsert-popup.dto';
import { SendSituacaoCadastroNotificationDto } from 'src/notifications/dto/send-situacao-cadastro-notification.dto';
import { SituacaoCadastroNotificationService } from 'src/notifications/services/situacao-cadastro-notification.service';
import { MarketingAgendamentoService } from 'src/notifications/services/marketing-agendamento.service';
import { PopupAuditService } from 'src/notifications/services/popup-audit.service';
import { LIMITE_IMAGEM } from 'src/infra/storage/limites-de-upload';
import { PushDisparoConsultaService } from 'src/notifications/services/push-disparo-consulta.service';
import { PushTokenService } from 'src/notifications/services/push-token.service';
import { SomenteAssociadoGuard } from 'src/infra/guards/somente-associado.guard';

@Controller('notifications')
export class NotificationsController {
  private readonly logger = new Logger(NotificationsController.name);

  private maskExpoPushToken(token?: string | null): string {
    if (!token) return 'ausente';
    if (token.length <= 16) return token;
    return `${token.slice(0, 12)}...${token.slice(-4)}`;
  }

  constructor(
    private readonly notificationsService: NotificationsService,
    private readonly produtor: ProdutorDeFilas,
    private readonly situacaoCadastroNotificationService: SituacaoCadastroNotificationService,
    private readonly marketingAgendamentoService: MarketingAgendamentoService,
    private readonly popupAuditService: PopupAuditService,
    private readonly disparos: PushDisparoConsultaService,
    private readonly tokens: PushTokenService,
  ) {}

  /**
   * POST /notifications/queue-test
   * Enfileira a notificação no BullMQ em vez de enviar diretamente.
   * Use este endpoint para verificar se a fila está operacional.
   * Rota de diagnóstico: só token com `role` ADMIN (envia push de texto livre
   * para qualquer Expo token).
   */
  @UseGuards(JwtAuthGuard, AdminRoleGuard)
  @Post('queue-test')
  async queueTestNotification(@Body() dto: TestNotificationDto) {
    const data = { plate: dto.plate, ignition: dto.ignition };
    // Diagnóstico com token livre: não há base conhecida para o job; o
    // envelope leva só os metadados de rastreio. Retry: o padrão da fila.
    const job = await this.produtor.enfileirar(
      NOTIFICATION_QUEUE,
      'push-test',
      {
        userId: dto.userId ?? 1,
        expoPushToken: dto.expoPushToken,
        title: dto.title,
        body: dto.body,
        data,
      },
    );
    return {
      queued: true,
      jobId: job.id,
      queue: NOTIFICATION_QUEUE,
      enqueuedAt: new Date().toISOString(),
    };
  }

  /** Rota de diagnóstico: só token com `role` ADMIN. */
  @UseGuards(JwtAuthGuard, AdminRoleGuard)
  @Post('test')
  async testNotification(@Body() dto: TestNotificationDto) {
    const data = {
      plate: dto.plate,
      ignition: dto.ignition,
    };
    // Nota: Para teste, usando um userId padrão (1)
    // Em produção, isso viria do token JWT
    return this.notificationsService.sendPushNotification(
      dto.userId ?? 1,
      dto.expoPushToken,
      dto.title,
      dto.body,
      data,
    );
  }

  /**
   * POST /notifications/register-token
   * Registra/atualiza o Expo Push Token do usuário autenticado.
   */
  @UseGuards(JwtAuthGuard)
  @Post('register-token')
  @HttpCode(HttpStatus.OK)
  async registerExpoPushToken(
    @Body() dto: RegisterExpoTokenDto,
    @Request() req: any,
  ) {
    return this.notificationsService.registerExpoPushToken(
      req.user.userId,
      dto.expoPushToken,
    );
  }

  /**
   * POST /notifications/unregister-token
   * O app chama ao sair (logout): a conta deixa de receber push neste
   * aparelho. Só apaga se o token informado ainda for o da conta.
   */
  @UseGuards(JwtAuthGuard, SomenteAssociadoGuard)
  @Post('unregister-token')
  @HttpCode(HttpStatus.OK)
  unregisterExpoPushToken(
    @Body() dto: RegisterExpoTokenDto,
    @Request() req: any,
  ) {
    return this.tokens.remover(Number(req.user.userId), dto.expoPushToken);
  }

  /**
   * GET /notifications/user/:userId/unread
   * Obtém notificações não lidas do usuário
   */
  @UseGuards(JwtAuthGuard)
  @Get('user/:userId/unread')
  async getUnreadNotifications(
    @Param('userId', ParseIntPipe) userId: number,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Request() req?: any,
  ) {
    // Validar que o userId do token corresponde ao userId do params
    if (req.user && req.user.userId !== userId) {
      throw new ForbiddenException(
        'Acesso negado: voce so pode ver suas proprias notificacoes',
      );
    }

    const limitNum = limit ? parseInt(limit, 10) : 50;
    const offsetNum = offset ? parseInt(offset, 10) : 0;

    return this.notificationsService.getUnreadNotifications(
      userId,
      limitNum,
      offsetNum,
    );
  }

  /**
   * GET /notifications/user/:userId
   * Obtém todas as notificações do usuário
   */
  @UseGuards(JwtAuthGuard)
  @Get('user/:userId')
  async getAllNotifications(
    @Param('userId', ParseIntPipe) userId: number,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Request() req?: any,
  ) {
    // Validar que o userId do token corresponde ao userId do params
    if (req.user && req.user.userId !== userId) {
      throw new ForbiddenException(
        'Acesso negado: voce so pode ver suas proprias notificacoes',
      );
    }

    const limitNum = limit ? parseInt(limit, 10) : 50;
    const offsetNum = offset ? parseInt(offset, 10) : 0;

    return this.notificationsService.getAllNotifications(
      userId,
      limitNum,
      offsetNum,
    );
  }

  /**
   * PATCH /notifications/:notificationId/read
   * Marca uma notificação como lida
   */
  @UseGuards(JwtAuthGuard)
  @Patch(':notificationId/read')
  async markAsRead(
    @Param('notificationId', ParseIntPipe) notificationId: number,
    @Request() req: any,
  ) {
    const userId = req.user.userId;
    return this.notificationsService.markAsRead(userId, notificationId);
  }

  /**
   * PATCH /notifications/user/:userId/read-all
   * Marca todas as notificações como lidas
   */
  @UseGuards(JwtAuthGuard)
  @Patch('user/:userId/read-all')
  async markAllAsRead(
    @Param('userId', ParseIntPipe) userId: number,
    @Request() req: any,
  ) {
    // Validar que o userId do token corresponde ao userId do params
    if (req.user.userId !== userId) {
      throw new ForbiddenException(
        'Acesso negado: voce so pode marcar suas proprias notificacoes',
      );
    }

    return this.notificationsService.markAllAsRead(userId);
  }

  /**
   * PATCH /notifications/user/:userId/delete-all
   * Marca todas as notificações de um usuário como deletadas (soft delete)
   */
  @UseGuards(JwtAuthGuard)
  @Patch('user/:userId/delete-all')
  @HttpCode(HttpStatus.OK)
  async deleteAllUserNotifications(
    @Param('userId', ParseIntPipe) userId: number,
    @Request() req: any,
  ) {
    // Validar que o userId do token corresponde ao userId do params
    if (req.user.userId !== userId) {
      throw new ForbiddenException(
        'Acesso negado: voce so pode deletar suas proprias notificacoes',
      );
    }

    const result =
      await this.notificationsService.deleteAllUserNotifications(userId);
    return {
      success: true,
      message: `${result.deletedCount} notificações marcadas como deletadas com sucesso`,
      deletedCount: result.deletedCount,
    };
  }

  /**
   * PATCH /notifications/:notificationId
   * Deleta uma notificação
   */
  @UseGuards(JwtAuthGuard)
  @Patch(':notificationId')
  @HttpCode(HttpStatus.OK)
  async deleteNotification(
    @Param('notificationId', ParseIntPipe) notificationId: number,
    @Request() req: any,
  ) {
    const userId = req.user.userId;
    await this.notificationsService.deleteNotification(userId, notificationId);
    return { success: true, message: 'Notificação deletada com sucesso' };
  }

  /**
   * POST /notifications/admin/marketing
   * Disparo de marketing em massa (painel administrativo). Com `agendarPara`,
   * só agenda. Sem ele, cria o disparo, enfileira os lotes e responde na
   * hora: `sentCount` = destinatários selecionados; as contagens finais
   * ficam no histórico. Header opcional `Idempotency-Key`: a repetição do
   * mesmo pedido recebe a primeira resposta.
   */
  @UseGuards(JwtAuthGuard, AdminRoleGuard, AdminPanelRoleGuard)
  @AdminPanelRoles(AdminPanelRole.MARKETING, AdminPanelRole.ADMIN)
  @Post('admin/marketing')
  @HttpCode(HttpStatus.OK)
  sendMarketingNotification(
    @Body() dto: SendMarketingNotificationDto,
    @Request() req: any,
    @ChaveDeIdempotencia() chaveDeIdempotencia?: string,
  ) {
    return this.notificationsService.dispararMarketing(dto, {
      adminUserId: req.user?.userId,
      chaveDeIdempotencia,
    });
  }

  /**
   * GET /notifications/admin/marketing/historico
   * Log dos disparos (imediatos, agendados e por planilha): quem pediu,
   * quando, status e contagens.
   */
  @UseGuards(JwtAuthGuard, AdminRoleGuard, AdminPanelRoleGuard)
  @AdminPanelRoles(AdminPanelRole.MARKETING, AdminPanelRole.ADMIN)
  @Get('admin/marketing/historico')
  listarHistoricoMarketing(@Query('limit') limit?: string) {
    return this.marketingAgendamentoService.listarHistorico(Number(limit));
  }

  /**
   * GET /notifications/admin/disparos/:id
   * Andamento e resultado de um disparo em massa (marketing ou planilha),
   * pelo `disparoId` devolvido na criação: contagem das entregas por estado
   * e os CPFs que ficaram sem push.
   */
  @UseGuards(JwtAuthGuard, AdminRoleGuard, AdminPanelRoleGuard)
  @AdminPanelRoles(AdminPanelRole.MARKETING, AdminPanelRole.ADMIN)
  @Get('admin/disparos/:id')
  consultarDisparo(@Param('id', ParseIntPipe) id: number) {
    return this.disparos.consultar(id);
  }

  /**
   * PATCH /notifications/admin/marketing/agendados/:id/cancelar
   * Cancela um disparo agendado que ainda não começou a ser enviado.
   */
  @UseGuards(JwtAuthGuard, AdminRoleGuard, AdminPanelRoleGuard)
  @AdminPanelRoles(AdminPanelRole.MARKETING, AdminPanelRole.ADMIN)
  @Patch('admin/marketing/agendados/:id/cancelar')
  @HttpCode(HttpStatus.OK)
  cancelarMarketingAgendada(
    @Param('id', ParseIntPipe) id: number,
    @Request() req: any,
  ) {
    return this.marketingAgendamentoService.cancelar(id, req.user?.userId);
  }

  /**
   * GET /notifications/admin/popup/historico
   * Log de inclusão/alteração de pop-up: usuário, ação e horário.
   */
  @UseGuards(JwtAuthGuard, AdminRoleGuard, AdminPanelRoleGuard)
  @AdminPanelRoles(AdminPanelRole.MARKETING, AdminPanelRole.ADMIN)
  @Get('admin/popup/historico')
  listarHistoricoPopup(@Query('limit') limit?: string) {
    return this.popupAuditService.listar(Number(limit));
  }

  /**
   * POST /notifications/admin/situacao-cadastro
   * Envia notificacao push em massa para os CPFs de uma planilha Excel
   * (mudanca de situacao no cadastro — ex.: Ativo -> Inadimplente).
   * Acesso: perfis MARKETING e ADMIN do painel. Responde depois de criar o
   * disparo e enfileirar os lotes (`sentCount` = destinatários selecionados).
   * Header opcional `Idempotency-Key`.
   */
  @UseGuards(JwtAuthGuard, AdminRoleGuard, AdminPanelRoleGuard)
  @AdminPanelRoles(AdminPanelRole.MARKETING, AdminPanelRole.ADMIN)
  @Post('admin/situacao-cadastro')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024 } }),
  )
  @HttpCode(HttpStatus.OK)
  async sendSituacaoCadastroNotification(
    @Body() dto: SendSituacaoCadastroNotificationDto,
    @UploadedFile() file: Express.Multer.File,
    @Request() req: any,
    @ChaveDeIdempotencia() chaveDeIdempotencia?: string,
  ) {
    if (!file) {
      throw new BadRequestException(
        'A planilha Excel (.xlsx) é obrigatória no campo "file"',
      );
    }

    const isXlsx =
      file.originalname?.toLowerCase().endsWith('.xlsx') ||
      file.mimetype ===
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

    if (!isXlsx) {
      throw new BadRequestException(
        'Formato de arquivo não suportado. Envie uma planilha .xlsx',
      );
    }

    return this.situacaoCadastroNotificationService.dispararPorPlanilha(
      {
        arquivo: file.buffer,
        title: dto.title,
        body: dto.body,
        data: dto.data,
      },
      { adminUserId: req.user?.userId, chaveDeIdempotencia },
    );
  }

  @Get('popup')
  @UseGuards(JwtAuthGuard)
  async getActivePopup() {
    return this.notificationsService.getActivePopup();
  }

  @Put('popup')
  @UseGuards(JwtAuthGuard, AdminRoleGuard, AdminPanelRoleGuard)
  @AdminPanelRoles(AdminPanelRole.MARKETING, AdminPanelRole.ADMIN)
  @UseInterceptors(FileInterceptor('image', LIMITE_IMAGEM))
  @HttpCode(HttpStatus.OK)
  async createPopup(
    @Body() dto: UpsertPopupDto,
    @UploadedFile() image: Express.Multer.File,
    @Request() req: any,
  ) {
    const popup = await this.notificationsService.upsertPopup(
      undefined,
      dto,
      req.user.userId,
      image,
    );
    await this.popupAuditService.registrar('CRIADO', popup, req.user.userId);
    return popup;
  }

  @Put('popup/:id')
  @UseGuards(JwtAuthGuard, AdminRoleGuard, AdminPanelRoleGuard)
  @AdminPanelRoles(AdminPanelRole.MARKETING, AdminPanelRole.ADMIN)
  @UseInterceptors(FileInterceptor('image', LIMITE_IMAGEM))
  @HttpCode(HttpStatus.OK)
  async updatePopup(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpsertPopupDto,
    @UploadedFile() image: Express.Multer.File,
    @Request() req: any,
  ) {
    const popup = await this.notificationsService.upsertPopup(
      id,
      dto,
      req.user.userId,
      image,
    );
    await this.popupAuditService.registrar(
      'ATUALIZADO',
      popup,
      req.user.userId,
    );
    return popup;
  }
}
