import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ListarIndicacoesQuery } from 'src/indicacao/dto/listar-indicacoes.query';
import { ListarIndicacoesService } from 'src/indicacao/services/listar-indicacoes.service';
import { AdminPanelRoles } from 'src/infra/decorators/admin-panel-roles.decorator';
import { AdminPanelRole } from 'src/infra/enums/admin-panel-role.enum';
import { AdminPanelRoleGuard } from 'src/infra/guards/admin-panel-role.guard';
import { JwtAuthGuard } from 'src/infra/guards/jwt-auth.guard';

/**
 * Indicações no painel administrativo (perfis INDICACAO e ADMIN).
 *
 * - `GET /api/admin/indicacoes?busca=&codigo=&origem=&pagina=&porPagina=`
 *
 * `busca` procura por nome do indicado, nome de quem indicou, placa,
 * telefone, CPF ou código de quem indicou; `codigo` filtra pelo código de
 * indicação do associado (o que vai no link), inteiro ou só o começo.
 */
@ApiTags('Indicação')
@ApiBearerAuth()
@Controller('admin/indicacoes')
@UseGuards(JwtAuthGuard, AdminPanelRoleGuard)
@AdminPanelRoles(AdminPanelRole.INDICACAO, AdminPanelRole.ADMIN)
export class IndicacaoAdminController {
  constructor(private readonly indicacoes: ListarIndicacoesService) {}

  @Get()
  @ApiOperation({ summary: 'Lista e busca as indicações' })
  listar(@Query() query: ListarIndicacoesQuery) {
    return this.indicacoes.listar(query);
  }
}
