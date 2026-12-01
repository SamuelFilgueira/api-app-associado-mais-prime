import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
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
import {
  UsuarioAutenticado,
  ehTokenDoPainel,
} from 'src/infra/auth/usuario-autenticado';
import { AdminPanelRoles } from 'src/infra/decorators/admin-panel-roles.decorator';
import { AdminPanelRole } from 'src/infra/enums/admin-panel-role.enum';
import { AdminPanelRoleGuard } from 'src/infra/guards/admin-panel-role.guard';
import { JwtAuthGuard } from 'src/infra/guards/jwt-auth.guard';

type RequisicaoDoPainel = RequisicaoComOrigem & { user: UsuarioAutenticado };

/**
 * Rastreabilidade de login no painel (perfil ADMIN): logins ativos e
 * histórico de acessos de um associado, e encerramento de sessões (conta
 * comprometida, aparelho perdido).
 *
 * - `GET  /api/admin/associados/:userId/sessoes`
 * - `GET  /api/admin/associados/:userId/acessos?pagina=&porPagina=`
 * - `DELETE /api/admin/associados/:userId/sessoes/:id`
 * - `POST /api/admin/associados/:userId/sessoes/encerrar-todas`
 *
 * O encerramento fica no histórico com `ator = painel:<id do usuário do painel>`.
 */
@Controller('admin/associados/:userId')
@UseGuards(JwtAuthGuard, AdminPanelRoleGuard)
@AdminPanelRoles(AdminPanelRole.ADMIN)
export class SessoesAdminController {
  constructor(
    private readonly consultar: ConsultarAcessosService,
    private readonly encerrar: EncerrarSessaoService,
  ) {}

  @Get('sessoes')
  sessoes(@Param('userId', ParseIntPipe) userId: number) {
    return this.consultar.sessoesAtivas(userId);
  }

  @Get('acessos')
  acessos(
    @Param('userId', ParseIntPipe) userId: number,
    @Query('pagina') pagina?: string,
    @Query('porPagina') porPagina?: string,
  ) {
    return this.consultar.historico(userId, pagina, porPagina);
  }

  @Delete('sessoes/:id')
  @HttpCode(200)
  encerrarSessao(
    @Param('userId', ParseIntPipe) userId: number,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Request() req: RequisicaoDoPainel,
  ) {
    return this.encerrar.encerrarPeloPainel(
      quemEncerra(req.user),
      userId,
      id,
      origemDaRequisicao(req),
    );
  }

  @Post('sessoes/encerrar-todas')
  @HttpCode(200)
  encerrarTodas(
    @Param('userId', ParseIntPipe) userId: number,
    @Request() req: RequisicaoDoPainel,
  ) {
    return this.encerrar.encerrarPeloPainel(
      quemEncerra(req.user),
      userId,
      null,
      origemDaRequisicao(req),
    );
  }
}

function quemEncerra(user: UsuarioAutenticado) {
  return { id: Number(user.userId), doPainel: ehTokenDoPainel(user) };
}
