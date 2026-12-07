import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Request,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { RegistrarIndicacaoDto } from 'src/indicacao/dto/registrar-indicacao.dto';
import { ConsultarLinkDeIndicacaoService } from 'src/indicacao/services/consultar-link-de-indicacao.service';
import { RegistrarIndicacaoService } from 'src/indicacao/services/registrar-indicacao.service';
import {
  RequisicaoComOrigem,
  origemDaRequisicao,
} from 'src/infra/auth/contexto-de-acesso';
import { LimiteDeTaxa } from 'src/infra/rate-limit/limite-de-taxa.decorator';

type RequisicaoPublica = RequisicaoComOrigem;

/**
 * Página pública do link de indicação (repositório PaginaIndicacaoApp).
 * Rotas SEM autenticação, de propósito: quem recebe o link ainda não é
 * associado. O que identifica quem indicou é o CÓDIGO de indicação
 * (aleatório), nunca o id da conta. São limitadas por IP e por telefone e
 * devolvem só o primeiro nome de quem indicou; código inexistente, fora do
 * formato ou de conta inativa recebe o mesmo 404.
 *
 * - `GET  /api/indicacao/publico/:codigo` — de quem é o link;
 * - `POST /api/indicacao/publico/:codigo` — o indicado envia os dados.
 */
@ApiTags('Indicação')
@Controller('indicacao/publico')
export class IndicacaoPublicaController {
  constructor(
    private readonly registrar: RegistrarIndicacaoService,
    private readonly link: ConsultarLinkDeIndicacaoService,
  ) {}

  @Get(':codigo')
  @LimiteDeTaxa('indicacao_link')
  @ApiOperation({ summary: 'Dono do link de indicação (primeiro nome)' })
  indicador(@Param('codigo') codigo: string) {
    return this.link.indicadorPublico(codigo);
  }

  @Post(':codigo')
  @HttpCode(201)
  @LimiteDeTaxa('indicacao_publica')
  @ApiOperation({ summary: 'Indicado se cadastra pelo link de indicação' })
  indicar(
    @Param('codigo') codigo: string,
    @Body() dto: RegistrarIndicacaoDto,
    @Request() req: RequisicaoPublica,
  ) {
    return this.registrar.peloLink(codigo, dto, origemDaRequisicao(req));
  }
}
