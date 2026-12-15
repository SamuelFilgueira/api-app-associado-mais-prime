import { BadRequestException, NotFoundException } from '@nestjs/common';
import { AssociadoService } from 'src/associado/services/associado.service';
import { InfraError } from 'src/shared/erros/erros';

jest.mock('bcrypt', () => ({
  hash: jest.fn().mockResolvedValue('hash-novo'),
}));

describe('AssociadoService.changePassword — auditoria', () => {
  const usuario = {
    id: 10,
    cpf: '12345678901',
    email: 'associado@x.com',
    name: 'Associado Teste',
  };

  let prisma: {
    user: { findUnique: jest.Mock; update: jest.Mock };
    userPasswordChangeLog: { create: jest.Mock };
  };
  let service: AssociadoService;
  let sessoes: { aposTrocaDeSenha: jest.Mock };
  let limitador: { zerar: jest.Mock };

  beforeEach(() => {
    prisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue(usuario),
        update: jest.fn().mockResolvedValue(usuario),
      },
      userPasswordChangeLog: { create: jest.fn().mockResolvedValue({}) },
    };
    sessoes = {
      aposTrocaDeSenha: jest.fn().mockResolvedValue({ encerradas: 0 }),
    };
    limitador = { zerar: jest.fn().mockResolvedValue(0) };
    service = new AssociadoService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      sessoes as never,
      limitador as never,
    );
  });

  it('registra reset feito pelo painel com id, e-mail e perfil do operador', async () => {
    const resposta = await service.changePassword(10, 'novaSenha', {
      userId: 7,
      email: 'operador@painel.com',
      adminRole: 'ADMIN',
      ipAddress: '10.0.0.1',
      userAgent: 'Mozilla/5.0',
    });

    expect(resposta).toEqual({
      message: 'Senha alterada com sucesso',
      primeiroLogin: false,
    });
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 10 } }),
    );
    expect(prisma.userPasswordChangeLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 10,
        userCpf: '12345678901',
        userEmail: 'associado@x.com',
        userName: 'Associado Teste',
        origem: 'PAINEL_ADMIN',
        adminPanelUserId: 7,
        adminPanelUserEmail: 'operador@painel.com',
        adminPanelUserRole: 'ADMIN',
        ipAddress: '10.0.0.1',
        userAgent: 'Mozilla/5.0',
      }),
    });
  });

  it('registra troca pelo próprio associado como origem APP sem dados de painel', async () => {
    await service.changePassword(10, 'novaSenha', {
      userId: 10,
      email: 'associado@x.com',
      ipAddress: '200.1.1.1',
    });

    expect(prisma.userPasswordChangeLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        origem: 'APP',
        adminPanelUserId: null,
        adminPanelUserEmail: null,
        adminPanelUserRole: null,
        ipAddress: '200.1.1.1',
      }),
    });
  });

  it('falha na auditoria não desfaz nem esconde a troca de senha', async () => {
    prisma.userPasswordChangeLog.create.mockRejectedValue(
      new Error('tabela inexistente'),
    );

    await expect(
      service.changePassword(10, 'novaSenha', {
        userId: 7,
        adminRole: 'ADMIN',
      }),
    ).resolves.toEqual(expect.objectContaining({ primeiroLogin: false }));
    expect(prisma.user.update).toHaveBeenCalledTimes(1);
  });

  it('não audita quando a senha é inválida ou o usuário não existe', async () => {
    await expect(service.changePassword(10, '123')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(
      service.changePassword(99, 'novaSenha'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.userPasswordChangeLog.create).not.toHaveBeenCalled();
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  describe('revogação dos logins na troca de senha', () => {
    it('derruba as sessões ANTES de gravar a senha, com o ator e a sessão atual', async () => {
      await service.changePassword(10, 'novaSenha', {
        userId: 10,
        sessaoId: 'sessao-atual',
        ipAddress: '200.1.1.1',
        userAgent: 'okhttp/4.12.0',
      });

      expect(sessoes.aposTrocaDeSenha).toHaveBeenCalledWith(
        10,
        expect.objectContaining({ userId: 10, sessaoId: 'sessao-atual' }),
        { ip: '200.1.1.1', userAgent: 'okhttp/4.12.0' },
      );
      expect(sessoes.aposTrocaDeSenha.mock.invocationCallOrder[0]).toBeLessThan(
        prisma.user.update.mock.invocationCallOrder[0],
      );
    });

    it('falha ao revogar: a senha NÃO muda e o erro chega ao chamador', async () => {
      sessoes.aposTrocaDeSenha.mockRejectedValue(new Error('banco fora'));

      await expect(
        service.changePassword(10, 'novaSenha', { userId: 10 }),
      ).rejects.toThrow('banco fora');
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(prisma.userPasswordChangeLog.create).not.toHaveBeenCalled();
    });

    it('senha inválida ou usuário inexistente: nenhuma sessão é derrubada', async () => {
      await expect(
        service.changePassword(10, '123', { userId: 10 }),
      ).rejects.toBeInstanceOf(BadRequestException);
      prisma.user.findUnique.mockResolvedValue(null);
      await expect(
        service.changePassword(99, 'novaSenha', { userId: 99 }),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(sessoes.aposTrocaDeSenha).not.toHaveBeenCalled();
    });

    it('a resposta continua a mesma (contrato do app e do painel)', async () => {
      await expect(
        service.changePassword(10, 'novaSenha', { userId: 10 }),
      ).resolves.toEqual({
        message: 'Senha alterada com sucesso',
        primeiroLogin: false,
      });
    });
  });

  describe('bloqueio por tentativas de login', () => {
    const CHAVES_DO_CPF = [
      'rl:-:autenticacao:0:id:12345678901',
      'rl:-:autenticacao:1:id:12345678901',
    ];

    it('reset pelo painel zera as tentativas do CPF ANTES de gravar a senha', async () => {
      await service.changePassword(10, 'novaSenha', {
        userId: 7,
        adminRole: 'COBRANCA',
      });

      expect(limitador.zerar).toHaveBeenCalledWith(CHAVES_DO_CPF);
      expect(limitador.zerar.mock.invocationCallOrder[0]).toBeLessThan(
        prisma.user.update.mock.invocationCallOrder[0],
      );
    });

    it('ADMIN legado do app (outra conta) também libera', async () => {
      await service.changePassword(10, 'novaSenha', { userId: 99 });

      expect(limitador.zerar).toHaveBeenCalledWith(CHAVES_DO_CPF);
    });

    it('troca pelo próprio associado não mexe no limite', async () => {
      await service.changePassword(10, 'novaSenha', { userId: 10 });

      expect(limitador.zerar).not.toHaveBeenCalled();
    });

    it('Redis fora: 503, a senha NÃO muda e nenhuma sessão cai', async () => {
      limitador.zerar.mockRejectedValue(new Error('Connection is closed.'));

      const erro = await service
        .changePassword(10, 'novaSenha', { userId: 7, adminRole: 'ADMIN' })
        .catch((e: unknown) => e);

      expect(erro).toBeInstanceOf(InfraError);
      expect((erro as InfraError).code).toBe('INFRA_REDIS_INDISPONIVEL');
      expect(sessoes.aposTrocaDeSenha).not.toHaveBeenCalled();
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(prisma.userPasswordChangeLog.create).not.toHaveBeenCalled();
    });

    it('senha inválida: nada é liberado', async () => {
      await expect(
        service.changePassword(10, '123', { userId: 7, adminRole: 'ADMIN' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(limitador.zerar).not.toHaveBeenCalled();
    });
  });
});
