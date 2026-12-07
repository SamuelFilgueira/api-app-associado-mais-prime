import { Injectable, Logger } from '@nestjs/common';
import {
  DadosInformados,
  OrigemDaIndicacao,
  normalizarCodigoDeIndicacao,
  normalizarIndicado,
} from 'src/indicacao/domain/indicacao';
import {
  IndicacaoRepository,
  Indicador,
} from 'src/indicacao/repositories/indicacao.repository';
import { CodigoDeIndicacaoService } from 'src/indicacao/services/codigo-de-indicacao.service';
import type { OrigemDaRequisicao } from 'src/infra/auth/contexto-de-acesso';
import { DomainError } from 'src/shared/erros/erros';
import { baseTag } from 'src/shared/log.util';
import { exigirBase } from 'src/shared/tenant/tenant-context';

export interface IndicacaoRegistrada {
  id: number;
  origem: OrigemDaIndicacao;
  nome: string;
  telefone: string;
  placa: string;
  email: string;
  criadoEm: Date;
}

/**
 * Código de indicação que não existe, fora do formato ou de conta inativa.
 * A resposta é a mesma nos três casos: a rota pública não diz qual foi.
 */
export function indicadorNaoEncontrado(): DomainError {
  return new DomainError(
    'INDICADOR_NAO_ENCONTRADO',
    'Link de indicação inválido ou expirado.',
    { status: 404 },
  );
}

/**
 * Registra a indicação de um novo cliente. Dois caminhos, a mesma regra:
 * - pelo app, o associado autenticado preenche os dados de quem indica;
 * - pelo link, o próprio indicado preenche na página pública e o código do
 *   associado vem da URL.
 *
 * Toda indicação guarda o código de quem indicou: é por ele que o painel
 * valida as indicações de cada associado.
 */
@Injectable()
export class RegistrarIndicacaoService {
  private readonly logger = new Logger(RegistrarIndicacaoService.name);

  constructor(
    private readonly repositorio: IndicacaoRepository,
    private readonly codigos: CodigoDeIndicacaoService,
  ) {}

  async peloApp(
    usuario: { userId: number; baseOrigin: string },
    dados: DadosInformados,
    requisicao: OrigemDaRequisicao,
  ): Promise<IndicacaoRegistrada> {
    const base = exigirBase(usuario.baseOrigin, 'indicacao pelo app');
    const indicado = normalizarIndicado(dados);
    const indicador = await this.repositorio.indicador(usuario.userId);
    if (!indicador?.ativo) throw indicadorNaoEncontrado();
    const indicadorCodigo = await this.codigos.doAssociado(indicador.id);
    const criadoEm = new Date();

    const criada = await this.repositorio.criar({
      ...indicado,
      indicador,
      indicadorCodigo,
      baseOrigin: base,
      origem: 'APP',
      ip: requisicao.ip,
      userAgent: requisicao.userAgent,
      criadoEm,
    });

    this.registrarNoLog(base, criada.id, 'APP');
    return { id: criada.id, origem: 'APP', ...indicado, criadoEm };
  }

  /**
   * Indicação feita pela página do link. A base é a do associado dono do
   * código.
   */
  async peloLink(
    codigoInformado: unknown,
    dados: DadosInformados,
    requisicao: OrigemDaRequisicao,
  ): Promise<{ registrada: true }> {
    const { codigo, indicador } =
      await this.exigirDonoDoCodigo(codigoInformado);
    const base = exigirBase(indicador.baseOrigin, 'indicacao pelo link');
    const indicado = normalizarIndicado(dados);

    const criada = await this.repositorio.criar({
      ...indicado,
      indicador,
      indicadorCodigo: codigo,
      baseOrigin: base,
      origem: 'LINK',
      ip: requisicao.ip,
      userAgent: requisicao.userAgent,
      criadoEm: new Date(),
    });

    this.registrarNoLog(base, criada.id, 'LINK');
    return { registrada: true };
  }

  /** Dono ativo do código do link; qualquer falha é o mesmo 404. */
  async exigirDonoDoCodigo(
    codigoInformado: unknown,
  ): Promise<{ codigo: string; indicador: Indicador }> {
    const codigo = normalizarCodigoDeIndicacao(codigoInformado);
    const indicador = codigo
      ? await this.repositorio.indicadorPorCodigo(codigo)
      : null;
    if (!codigo || !indicador?.ativo) throw indicadorNaoEncontrado();
    return { codigo, indicador };
  }

  private registrarNoLog(
    base: string,
    id: number,
    origem: OrigemDaIndicacao,
  ): void {
    this.logger.log(
      `${baseTag(base)} indicação #${id} registrada (origem=${origem})`,
    );
  }
}
