import { Injectable } from '@nestjs/common';
import { paginaDeIndicacaoUrl } from 'src/config/indicacao.config';
import {
  montarLinkDeIndicacao,
  primeiroNome,
} from 'src/indicacao/domain/indicacao';
import { CodigoDeIndicacaoService } from 'src/indicacao/services/codigo-de-indicacao.service';
import { RegistrarIndicacaoService } from 'src/indicacao/services/registrar-indicacao.service';

export interface MeuLinkDeIndicacao {
  /** Código de indicação do associado (não é o id da conta). */
  codigo: string;
  /** `null` enquanto `INDICACAO_PAGINA_URL` não estiver configurada. */
  link: string | null;
}

export interface IndicadorPublico {
  codigo: string;
  /** Só o primeiro nome: a rota é pública. */
  nome: string;
}

/** Leituras do link de indicação: a do próprio associado e a da página pública. */
@Injectable()
export class ConsultarLinkDeIndicacaoService {
  constructor(
    private readonly codigos: CodigoDeIndicacaoService,
    private readonly registrar: RegistrarIndicacaoService,
  ) {}

  /** Código e link do associado; o código nasce aqui, no primeiro pedido. */
  async meuLink(userId: number): Promise<MeuLinkDeIndicacao> {
    const codigo = await this.codigos.doAssociado(userId);
    return {
      codigo,
      link: montarLinkDeIndicacao(paginaDeIndicacaoUrl(), codigo),
    };
  }

  /** Quem é o dono do link — o que a página mostra antes do formulário. */
  async indicadorPublico(codigoInformado: unknown): Promise<IndicadorPublico> {
    const { codigo, indicador } =
      await this.registrar.exigirDonoDoCodigo(codigoInformado);
    return { codigo, nome: primeiroNome(indicador.nome) };
  }
}
