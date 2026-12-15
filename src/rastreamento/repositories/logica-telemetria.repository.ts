import { Injectable } from '@nestjs/common';
import { PrismaService } from 'src/database/prisma.service';

/** Linha de `LogicaTelemetria`: um veículo da Lógica e o que está cadastrado. */
export interface TelemetriaDoVeiculo {
  veiculoId: number;
  chassi: string;
  placa: string | null;
  baseOrigin: string | null;
  /** Telemetria tipo 1 (ignição ligada) cadastrada na Lógica. */
  ignicaoLigada: boolean;
  /** Telemetria tipo 4 (ignição desligada) cadastrada na Lógica. */
  ignicaoDesligada: boolean;
}

const SELECAO = {
  veiculoId: true,
  chassi: true,
  placa: true,
  baseOrigin: true,
  ignicaoLigada: true,
  ignicaoDesligada: true,
} as const;

function ehViolacaoDeUnicidade(erro: unknown): boolean {
  return (erro as { code?: unknown } | null)?.code === 'P2002';
}

/**
 * `LogicaTelemetria`: do `veiculoId` da Lógica ao chassi local. É o caminho
 * principal para descobrir de quem é um evento do webhook (que não traz
 * chassi); a placa do cadastro local é a reserva.
 */
@Injectable()
export class LogicaTelemetriaRepository {
  constructor(private readonly prisma: PrismaService) {}

  async porVeiculoId(veiculoId: number): Promise<TelemetriaDoVeiculo | null> {
    return this.prisma.logicaTelemetria.findUnique({
      where: { veiculoId },
      select: SELECAO,
    });
  }

  /** Cadastro mais recente do chassi (o rastreador pode ter sido trocado). */
  async porChassi(chassi: string): Promise<TelemetriaDoVeiculo | null> {
    if (!chassi) return null;
    return this.prisma.logicaTelemetria.findFirst({
      where: { chassi },
      orderBy: { id: 'desc' },
      select: SELECAO,
    });
  }

  /**
   * Garante a linha do veículo, ANTES de cadastrar a telemetria na Lógica:
   * se o evento chegar logo em seguida, o veículo já é encontrado. Linha
   * existente só tem a identificação atualizada — o que está cadastrado
   * (`ignicaoLigada`/`ignicaoDesligada`) muda por `marcar`.
   */
  async gravar(veiculo: {
    veiculoId: number;
    chassi: string;
    placa: string | null;
    baseOrigin: string | null;
  }): Promise<void> {
    const identificacao = {
      chassi: veiculo.chassi.slice(0, 100),
      placa: veiculo.placa ? veiculo.placa.slice(0, 20) : null,
      baseOrigin: veiculo.baseOrigin,
    };
    try {
      await this.prisma.logicaTelemetria.create({
        data: { veiculoId: veiculo.veiculoId, ...identificacao },
      });
      return;
    } catch (erro) {
      if (!ehViolacaoDeUnicidade(erro)) throw erro;
    }
    await this.prisma.logicaTelemetria.updateMany({
      where: { veiculoId: veiculo.veiculoId },
      data: identificacao,
    });
  }

  /** Registra o que ficou cadastrado (ou removido) na Lógica. */
  async marcar(
    veiculoId: number,
    cadastrado: { ignicaoLigada?: boolean; ignicaoDesligada?: boolean },
  ): Promise<void> {
    await this.prisma.logicaTelemetria.updateMany({
      where: { veiculoId },
      data: cadastrado,
    });
  }

  /**
   * Reserva para evento de veículo que não está em `LogicaTelemetria`
   * (telemetria cadastrada fora do app): o chassi do cadastro local com
   * aquela placa. Só vale quando a placa leva a UM chassi ativo — placa
   * repetida em chassis diferentes não identifica ninguém.
   */
  async chassiPelaPlaca(variantes: readonly string[]): Promise<string | null> {
    if (variantes.length === 0) return null;
    const vinculos = await this.prisma.userVehicle.findMany({
      where: {
        plate: { in: [...variantes] },
        isActive: true,
        user: { isActive: true },
      },
      select: { chassi: true },
    });
    const chassis = new Set(vinculos.map((v) => v.chassi.trim().toUpperCase()));
    if (chassis.size !== 1) return null;
    return vinculos[0].chassi;
  }
}
