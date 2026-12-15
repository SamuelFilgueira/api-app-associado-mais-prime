-- Webhook da Lógica Soluções (alertas de ignição): tabela que liga o
-- `veiculoId` da Lógica ao chassi local, preenchida quando o associado liga
-- o alerta pelo app. Só expansão: uma tabela nova, sem chave estrangeira.
-- Nenhuma tabela existente é alterada (`VehicleWebhookEvent` fica como está;
-- os eventos da Lógica entram nela com `provider = 'LOGICA'`).

-- CreateTable
CREATE TABLE `LogicaTelemetria` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `veiculoId` INTEGER NOT NULL,
    `chassi` VARCHAR(100) NOT NULL,
    `placa` VARCHAR(20) NULL,
    `baseOrigin` VARCHAR(50) NULL,
    `ignicaoLigada` BOOLEAN NOT NULL DEFAULT false,
    `ignicaoDesligada` BOOLEAN NOT NULL DEFAULT false,
    `criadoEm` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `atualizadoEm` DATETIME(3) NOT NULL,

    UNIQUE INDEX `LogicaTelemetria_veiculoId_key`(`veiculoId`),
    INDEX `LogicaTelemetria_chassi_idx`(`chassi`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
