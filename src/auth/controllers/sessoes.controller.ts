import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import { ConsultarAcessosService } from 'src/auth/services/sessoes/consultar-acessos.service';
import { EncerrarSessaoService } from 'src/auth/services/sessoes/encerrar-sessao.service';
import {
  RequisicaoComOrigem,
  origemDaRequisicao,
} from 'src/infra/auth/contexto-de-acesso';
import { UsuarioAutenticado } from 'src/infra/auth/usuario-autenticado';
import { JwtAuthGuard } from 'src/infra/guards/jwt-auth.guard';
import { SomenteAssociadoGuard } from 'src/infra/guards/somente-associado.guard';

type RequisicaoDoApp = RequisicaoComOrigem & { user: UsuarioAutenticado };

/**
 * Rastreabilidade de login no app: o associado vê e encerra os próprios
 * acessos. Exclusivo do app (token do painel é recusado); o painel usa
 * `/api/admin/associados/:userId/...`.
 *
 * - `GET    /api/auth/sessoes` — logins ativos, por aparelho (`atual` marca o que consultou);
 * - `DELETE /api/auth/sessoes/:id` — encerra um login (outro aparelho);
 * - `POST   /api/auth/sessoes/encerrar-outras` — sai de todos os outros aparelhos;
 * - `GET    /api/auth/acessos?pagina=&porPagina=` — histórico de acessos da conta;
 * - `POST   /api/auth/logout` — encerra a sessão do próprio token.
 */
@Controller('auth')
@UseGuards(JwtAuthGuard, SomenteAssociadoGuard)
export class SessoesController {
  constructor(
    private readonly consultar: ConsultarAcessosService,
    private readonly encerrar: EncerrarSessaoService,
  ) {}

  @Get('sessoes')
  sessoes(@Request() req: RequisicaoDoApp) {
    return this.consultar.sessoesAtivas(
      Number(req.user.userId),
      req.user.sessaoId,
    );
  }

  @Delete('sessoes/:id')
  @HttpCode(200)
  encerrarSessao(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Request() req: RequisicaoDoApp,
  ) {
    return this.encerrar.encerrarDoAssociado(
      Number(req.user.userId),
      id,
      req.user.sessaoId,
      origemDaRequisicao(req),
    );
  }

  @Post('sessoes/encerrar-outras')
  @HttpCode(200)
  encerrarOutras(@Request() req: RequisicaoDoApp) {
    return this.encerrar.encerrarOutras(
      Number(req.user.userId),
      req.user.sessaoId,
      origemDaRequisicao(req),
    );
  }

  @Get('acessos')
  acessos(
    @Request() req: RequisicaoDoApp,
    @Query('pagina') pagina?: string,
    @Query('porPagina') porPagina?: string,
  ) {
    return this.consultar.historico(Number(req.user.userId), pagina, porPagina);
  }

  @Post('logout')
  @HttpCode(200)
  logout(@Request() req: RequisicaoDoApp) {
    return this.encerrar.logout(
      Number(req.user.userId),
      req.user.sessaoId,
      origemDaRequisicao(req),
    );
  }
}
