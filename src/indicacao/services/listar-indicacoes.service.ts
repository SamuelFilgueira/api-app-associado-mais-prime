import { Injectable } from '@nestjs/common';
import {
  ehOrigemDaIndicacao,
  interpretarBusca,
  lerFiltroDeCodigo,
  paginar,
} from 'src/indicacao/domain/indicacao';
import {
  IndicacaoDoPainel,
  IndicacaoRepository,
} from 'src/indicacao/repositories/indicacao.repository';

export interface FiltroInformado {
  busca?: unknown;
  codigo?: unknown;
  origem?: unknown;
  pagina?: unknown;
  porPagina?: unknown;
}

export interface IndicacoesDoPainel {
  pagina: number;
  porPagina: number;
  total: number;
  itens: IndicacaoDoPainel[];
}

/**
 * Lista do painel (perfis INDICACAO e ADMIN), da mais recente para a mais
 * antiga. Busca por nome do indicado ou de quem indicou, placa, telefone,
 * CPF ou código de quem indicou; filtros por código de indicação e por
 * origem.
 */
@Injectable()
export class ListarIndicacoesService {
  constructor(private readonly repositorio: IndicacaoRepository) {}

  async listar(filtro: FiltroInformado): Promise<IndicacoesDoPainel> {
    const p = paginar(filtro.pagina, filtro.porPagina);
    const { total, itens } = await this.repositorio.listar(
      {
        busca: interpretarBusca(filtro.busca),
        codigo: lerFiltroDeCodigo(filtro.codigo),
        origem: ehOrigemDaIndicacao(filtro.origem) ? filtro.origem : null,
      },
      p.pular,
      p.porPagina,
    );
    return { pagina: p.pagina, porPagina: p.porPagina, total, itens };
  }
}
