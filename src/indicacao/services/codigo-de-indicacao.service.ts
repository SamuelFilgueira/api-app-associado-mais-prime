import { Injectable } from '@nestjs/common';
import { randomInt } from 'crypto';
import { gerarCodigoDeIndicacao } from 'src/indicacao/domain/indicacao';
import { IndicacaoRepository } from 'src/indicacao/repositories/indicacao.repository';
import { InfraError } from 'src/shared/erros/erros';

/** Sorteios seguidos que caem em código já usado antes de desistir. */
const TENTATIVAS = 5;

/**
 * Código de indicação do associado: um por associado, aleatório, criado na
 * primeira vez em que é pedido (ao abrir a tela de indicação ou ao indicar
 * pelo app) e nunca mais trocado. É ele que vai no link — o id da conta
 * não sai em rota pública.
 */
@Injectable()
export class CodigoDeIndicacaoService {
  /** Fonte criptográfica; os testes trocam para forçar colisão. */
  sortear: (limite: number) => number = (limite) => randomInt(limite);

  constructor(private readonly repositorio: IndicacaoRepository) {}

  async doAssociado(userId: number): Promise<string> {
    const existente = await this.repositorio.codigoDoAssociado(userId);
    if (existente) return existente;

    for (let tentativa = 0; tentativa < TENTATIVAS; tentativa++) {
      const codigo = await this.repositorio.reservarCodigo(
        userId,
        gerarCodigoDeIndicacao(this.sortear),
      );
      if (codigo) return codigo;
    }

    // Com 31^8 combinações, cinco colisões seguidas indicam problema no
    // banco ou no sorteio, não azar.
    throw new InfraError(
      'banco',
      'Não foi possível gerar seu código de indicação. Tente novamente em instantes.',
    );
  }
}
