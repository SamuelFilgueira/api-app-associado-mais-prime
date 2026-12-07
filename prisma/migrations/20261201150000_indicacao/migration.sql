-- Indicação de novos clientes: código de indicação de cada associado (é ele,
-- e não o id, que vai no link), tabela das indicações (app e link) e o
-- perfil INDICACAO do painel. Só expansão: tabelas novas e um valor novo no
-- enum de perfis (os existentes não mudam).

-- AlterTable
ALTER TABLE `AdminPanelUser` MODIFY `role` ENUM('REVISTORIA', 'EVENTOS', 'MARKETING', 'COBRANCA', 'ADMIN', 'RESET_PASSWORD', 'INDICACAO') NOT NULL;

-- CreateTable
CREATE TABLE `CodigoDeIndicacao` (
    `userId` INTEGER NOT NULL,
    `codigo` VARCHAR(12) NOT NULL,
    `criadoEm` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `CodigoDeIndicacao_codigo_key`(`codigo`),
    PRIMARY KEY (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Indicacao` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `indicadorCodigo` VARCHAR(12) NOT NULL,
    `indicadorId` INTEGER NOT NULL,
    `indicadorNome` VARCHAR(191) NOT NULL,
    `indicadorCpf` VARCHAR(14) NULL,
    `baseOrigin` VARCHAR(50) NOT NULL,
    `origem` VARCHAR(10) NOT NULL,
    `nome` VARCHAR(150) NOT NULL,
    `telefone` VARCHAR(11) NOT NULL,
    `placa` VARCHAR(7) NOT NULL,
    `email` VARCHAR(150) NOT NULL,
    `ipAddress` VARCHAR(45) NULL,
    `userAgent` VARCHAR(500) NULL,
    `criadoEm` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `Indicacao_indicadorCodigo_criadoEm_idx`(`indicadorCodigo`, `criadoEm`),
    INDEX `Indicacao_indicadorId_criadoEm_idx`(`indicadorId`, `criadoEm`),
    INDEX `Indicacao_criadoEm_idx`(`criadoEm`),
    INDEX `Indicacao_placa_idx`(`placa`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

