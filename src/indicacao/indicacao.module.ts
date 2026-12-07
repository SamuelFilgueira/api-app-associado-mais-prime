import { Module } from '@nestjs/common';
import { IndicacaoAdminController } from 'src/indicacao/controllers/indicacao-admin.controller';
import { IndicacaoPublicaController } from 'src/indicacao/controllers/indicacao-publica.controller';
import { IndicacaoController } from 'src/indicacao/controllers/indicacao.controller';
import { IndicacaoRepository } from 'src/indicacao/repositories/indicacao.repository';
import { CodigoDeIndicacaoService } from 'src/indicacao/services/codigo-de-indicacao.service';
import { ConsultarLinkDeIndicacaoService } from 'src/indicacao/services/consultar-link-de-indicacao.service';
import { ListarIndicacoesService } from 'src/indicacao/services/listar-indicacoes.service';
import { RegistrarIndicacaoService } from 'src/indicacao/services/registrar-indicacao.service';

/**
 * Indicação de novos clientes: formulário do app, página pública do link de
 * indicação e consulta no painel (docs/INDICACAO.md).
 */
@Module({
  controllers: [
    IndicacaoController,
    IndicacaoPublicaController,
    IndicacaoAdminController,
  ],
  providers: [
    IndicacaoRepository,
    CodigoDeIndicacaoService,
    RegistrarIndicacaoService,
    ConsultarLinkDeIndicacaoService,
    ListarIndicacoesService,
  ],
})
export class IndicacaoModule {}
