import { Injectable } from '@nestjs/common';
import {
  ContextoDeAcesso,
  normalizarDispositivo,
  normalizarIp,
  normalizarUserAgent,
} from 'src/auth/domain/sessao-login';
import { SessaoLoginRepository } from 'src/auth/repositories/sessao-login.repository';
import { metricas } from 'src/infra/observability/metricas';

/**
 * Login recusado. Só entra no histórico quando o CPF é de uma conta
 * existente (é o histórico DAQUELA conta); CPF sem conta só conta na métrica,
 * sem gravar o documento digitado.
 */
@Injectable()
export class RegistrarFalhaDeLoginService {
  constructor(private readonly repositorio: SessaoLoginRepository) {}

  async registrar(
    cpf: string,
    contexto?: ContextoDeAcesso | null,
  ): Promise<void> {
    const userId = cpf ? await this.repositorio.idDoUsuarioPorCpf(cpf) : null;
    if (userId === null) {
      metricas.loginApp.inc({
        origem: 'login',
        resultado: 'conta_inexistente',
      });
      return;
    }

    const userAgent = normalizarUserAgent(contexto?.userAgent);
    await this.repositorio.registrarEvento({
      userId,
      tipo: 'LOGIN_FALHOU',
      criadoEm: new Date(),
      ip: normalizarIp(contexto?.ip),
      userAgent,
      dispositivo: normalizarDispositivo(contexto?.dispositivo, userAgent),
    });
    metricas.loginApp.inc({ origem: 'login', resultado: 'senha_invalida' });
  }
}
