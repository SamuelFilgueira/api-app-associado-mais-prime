import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from 'src/database/prisma.service';
import { PushGateway } from 'src/integrations/expo/push.gateway';
import {
  TipoDeAlertaDeIgnicao,
  montarAlertaDeIgnicao,
} from 'src/notifications/domain/alerta-ignicao';
import { jobIdDoAlerta } from 'src/notifications/domain/alerta-veiculo';
import { JOB_ALERTA_VEICULO } from 'src/notifications/services/alerta-veiculo.service';
import type { PedidoDePushUnitario } from 'src/notifications/services/push-unitario.service';
import { ProdutorDeFilas } from 'src/queue/produtor-de-filas.service';
import { NOTIFICATION_QUEUE } from 'src/queue/queue.module';

export interface OpcoesDoAlertaDeIgnicao {
  /**
   * Chave que identifica o evento de origem. Com ela, o reprocessamento do
   * mesmo evento não gera um segundo push.
   */
  chaveDoEvento?: string;
  /** Placa do evento, usada quando o cadastro local do veículo não tem placa. */
  placa?: string | null;
}

/**
 * Alerta de ignição ligada ou desligada cujo tipo já vem classificado por
 * quem recebeu o evento (webhook da Lógica).
 *
 * A escolha de QUEM recebe é a mesma do `AlertaVeiculoService` (webhook da
 * M7), que não foi alterado: vínculos ativos do chassi com o alerta ligado
 * no veículo — ou, se o veículo ainda está `null`, na conta. Um push por
 * usuário na `NOTIFICATION_QUEUE`, com o mesmo nome de job.
 */
@Injectable()
export class AlertaIgnicaoService {
  private readonly logger = new Logger(AlertaIgnicaoService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: PushGateway,
    private readonly produtor: ProdutorDeFilas,
  ) {}

  /** `sent` = pushes enfileirados; `skipped` = usuários sem token válido. */
  async disparar(
    chassi: string,
    tipo: TipoDeAlertaDeIgnicao,
    opcoes: OpcoesDoAlertaDeIgnicao = {},
  ): Promise<{ sent: number; skipped: number }> {
    const vinculos = await this.prisma.userVehicle.findMany({
      where: { chassi, isActive: true, user: { isActive: true } },
      select: {
        userId: true,
        plate: true,
        notificacaoIgnicao: true,
        user: { select: { notificacaoIgnicao: true } },
      },
    });
    const veiculos = vinculos.filter(
      (v) => v.notificacaoIgnicao ?? v.user.notificacaoIgnicao,
    );
    if (veiculos.length === 0) {
      this.logger.log(
        `[Webhook] Nenhum usuário com notificacaoIgnicao ativa para chassi "${chassi}"`,
      );
      return { sent: 0, skipped: 0 };
    }

    const usuarios = await this.prisma.user.findMany({
      where: {
        id: { in: veiculos.map((v) => v.userId) },
        isActive: true,
        expoPushToken: { not: null },
      },
      select: { id: true, expoPushToken: true, baseOrigin: true },
    });
    const porId = new Map(usuarios.map((u) => [u.id, u]));

    let sent = 0;
    let skipped = 0;
    for (const veiculo of veiculos) {
      const usuario = porId.get(veiculo.userId);
      if (!usuario || !this.gateway.tokenValido(usuario.expoPushToken)) {
        this.logger.warn(
          `[Webhook] Token inválido ou ausente para user ${veiculo.userId} — ignorando`,
        );
        skipped++;
        continue;
      }

      const alerta = montarAlertaDeIgnicao(tipo, {
        chassi,
        plate: veiculo.plate ?? opcoes.placa ?? null,
      });
      await this.produtor.enfileirar<PedidoDePushUnitario>(
        NOTIFICATION_QUEUE,
        JOB_ALERTA_VEICULO,
        {
          userId: usuario.id,
          expoPushToken: usuario.expoPushToken,
          ...alerta,
        },
        {
          base: usuario.baseOrigin,
          jobId: jobIdDoAlerta(opcoes.chaveDoEvento, usuario.id),
        },
      );
      sent++;
    }

    return { sent, skipped };
  }
}
