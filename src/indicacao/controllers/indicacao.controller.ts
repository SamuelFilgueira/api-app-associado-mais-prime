import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Request,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RegistrarIndicacaoDto } from 'src/indicacao/dto/registrar-indicacao.dto';
import { ConsultarLinkDeIndicacaoService } from 'src/indicacao/services/consultar-link-de-indicacao.service';
import { RegistrarIndicacaoService } from 'src/indicacao/services/registrar-indicacao.service';
import {
  RequisicaoComOrigem,
  origemDaRequisicao,
} from 'src/infra/auth/contexto-de-acesso';
import { UsuarioAutenticado } from 'src/infra/auth/usuario-autenticado';
import { BaseOrigin } from 'src/infra/decorators/base-origin.decorator';
import { JwtAuthGuard } from 'src/infra/guards/jwt-auth.guard';
import { SomenteAssociadoGuard } from 'src/infra/guards/somente-associado.guard';
import { ChaveDeIdempotencia } from 'src/infra/idempotencia/chave-de-idempotencia.decorator';
import { IdempotenciaService } from 'src/infra/idempotencia/idempotencia.service';
import { LimiteDeTaxa } from 'src/infra/rate-limit/limite-de-taxa.decorator';

type RequisicaoDoApp = RequisicaoComOrigem & { user: UsuarioAutenticado };

/**
 * Indicação de novos clientes no app (exclusivo do associado; token do
 * painel é recusado).
 *
 * - `POST /api/indicacao` — indica alguém (nome, telefone, placa, e-mail);
 * - `GET  /api/indicacao/meu-link` — código de indicação do associado e o
 *   link para compartilhar.
 */
@ApiTags('Indicação')
@ApiBearerAuth()
@Controller('indicacao')
@UseGuards(JwtAuthGuard, SomenteAssociadoGuard)
export class IndicacaoController {
  constructor(
    private readonly registrar: RegistrarIndicacaoService,
    private readonly link: ConsultarLinkDeIndicacaoService,
    private readonly idempotencia: IdempotenciaService,
  ) {}

  @Post()
  @HttpCode(201)
  @LimiteDeTaxa('indicacao')
  @ApiOperation({ summary: 'Associado indica um novo cliente' })
  indicar(
    @Body() dto: RegistrarIndicacaoDto,
    @BaseOrigin() baseOrigin: string,
    @Request() req: RequisicaoDoApp,
    @ChaveDeIdempotencia() chave?: string,
  ) {
    const userId = Number(req.user.userId);
    // Com `Idempotency-Key`, o reenvio da MESMA tentativa (resposta perdida,
    // toque repetido) devolve a indicação já gravada em vez de criar outra.
    return this.idempotencia.executar(
      { userId, escopo: 'indicacao.registrar', chave, corpo: dto },
      () =>
        this.registrar.peloApp(
          { userId, baseOrigin },
          dto,
          origemDaRequisicao(req),
        ),
    );
  }

  @Get('meu-link')
  @ApiOperation({ summary: 'Código e link de indicação do associado' })
  meuLink(@Request() req: RequisicaoDoApp) {
    return this.link.meuLink(Number(req.user.userId));
  }
}
