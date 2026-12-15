import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { logicaWebhook } from 'src/config/integracoes.config';
import { segredosIguais } from 'src/infra/auth/comparacao-segura';

/** Tira o esquema (`Bearer `) quando a Lógica o acrescenta ao valor. */
function semEsquema(valor: string): string {
  return valor.replace(/^Bearer\s+/i, '').trim();
}

/**
 * Autentica o webhook da Lógica: o segredo cadastrado no campo
 * "Autenticação" do alerta chega num cabeçalho (padrão `Authorization`) e
 * tem de ser igual a `LOGICA_WEBHOOK_TOKEN`. Aceita o valor puro ou com o
 * prefixo `Bearer`.
 *
 * Sem segredo configurado a rota recusa tudo: webhook aberto deixaria
 * qualquer um disparar push para os associados.
 */
@Injectable()
export class LogicaWebhookGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const { segredo, cabecalho } = logicaWebhook();
    const request = context.switchToHttp().getRequest<Request>();
    const bruto = request.headers[cabecalho];
    const recebido = Array.isArray(bruto) ? bruto[0] : bruto;

    if (
      typeof recebido !== 'string' ||
      !(
        segredosIguais(recebido.trim(), segredo) ||
        segredosIguais(semEsquema(recebido), segredo)
      )
    ) {
      throw new UnauthorizedException('Webhook não autorizado');
    }
    return true;
  }
}
