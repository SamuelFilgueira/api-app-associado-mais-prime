-- Registro de token de push (`POST /notifications/register-token`): o token
-- do aparelho passa a ficar em uma conta só, e a busca "quem mais tem este
-- token" roda a cada registro. Sem índice seria varredura da tabela `user`.
CREATE INDEX `User_expoPushToken_idx` ON `user`(`expoPushToken`);
