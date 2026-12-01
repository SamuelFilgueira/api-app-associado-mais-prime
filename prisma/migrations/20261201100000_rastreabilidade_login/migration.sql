-- Rastreabilidade de login do app: sessões (uma por token, id na claim
-- `sid` do JWT) e histórico de acessos da conta. Só tabelas novas: expansão.

-- CreateTable
CREATE TABLE `SessaoLogin` (
    `id` VARCHAR(36) NOT NULL,
    `userId` INTEGER NOT NULL,
    `baseOrigin` VARCHAR(50) NOT NULL,
    `origem` VARCHAR(20) NOT NULL,
    `dispositivoId` VARCHAR(100) NULL,
    `dispositivoNome` VARCHAR(100) NULL,
    `dispositivoModelo` VARCHAR(100) NULL,
    `fabricante` VARCHAR(60) NULL,
    `plataforma` VARCHAR(20) NOT NULL,
    `versaoSistema` VARCHAR(40) NULL,
    `versaoApp` VARCHAR(40) NULL,
    `ipCriacao` VARCHAR(45) NULL,
    `userAgent` VARCHAR(500) NULL,
    `criadaEm` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `expiraEm` DATETIME(3) NOT NULL,
    `ultimaAtividadeEm` DATETIME(3) NOT NULL,
    `ultimoIp` VARCHAR(45) NULL,
    `encerradaEm` DATETIME(3) NULL,
    `motivoEncerramento` VARCHAR(40) NULL,
    `encerradaPor` VARCHAR(60) NULL,

    INDEX `SessaoLogin_userId_ativas_idx`(`userId`, `encerradaEm`, `expiraEm`),
    INDEX `SessaoLogin_userId_dispositivoId_idx`(`userId`, `dispositivoId`),
    INDEX `SessaoLogin_criadaEm_idx`(`criadaEm`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AcessoContaLog` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `userId` INTEGER NOT NULL,
    `sessaoId` VARCHAR(36) NULL,
    `tipo` VARCHAR(30) NOT NULL,
    `motivo` VARCHAR(40) NULL,
    `ator` VARCHAR(60) NULL,
    `ipAddress` VARCHAR(45) NULL,
    `userAgent` VARCHAR(500) NULL,
    `dispositivoId` VARCHAR(100) NULL,
    `dispositivoModelo` VARCHAR(100) NULL,
    `plataforma` VARCHAR(20) NULL,
    `versaoSistema` VARCHAR(40) NULL,
    `versaoApp` VARCHAR(40) NULL,
    `criadoEm` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `AcessoContaLog_userId_criadoEm_idx`(`userId`, `criadoEm`),
    INDEX `AcessoContaLog_sessaoId_idx`(`sessaoId`),
    INDEX `AcessoContaLog_criadoEm_idx`(`criadoEm`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

