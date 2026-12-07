-- Régua de boletos por dias (BOLETO_NOTIFICACAO_REGUA_DIAS): a etapa deixa de
-- ser um conjunto fechado (DM5, D0, D1, D5, D6, D20) e passa a aceitar um nome
-- por dia configurado (DM10, DM3, D2...). As linhas existentes mantêm o mesmo
-- texto; os índices (inclusive a unique de idempotência) continuam os mesmos.

-- AlterTable
ALTER TABLE `BoletoNotificacaoExecucao` MODIFY `tipoMensagem` VARCHAR(10) NOT NULL;

-- AlterTable
ALTER TABLE `BoletoNotificacaoLog` MODIFY `tipoMensagem` VARCHAR(10) NOT NULL;
