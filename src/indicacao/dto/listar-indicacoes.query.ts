import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { ORIGENS_DA_INDICACAO } from 'src/indicacao/domain/indicacao';

/** Filtro vazio (`?origem=`) é o mesmo que filtro ausente. */
const vazioComoAusente = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

export class ListarIndicacoesQuery {
  @ApiPropertyOptional({
    description:
      'Busca livre: nome do indicado, nome de quem indicou, placa, telefone, CPF ou código de quem indicou',
  })
  @Transform(vazioComoAusente)
  @IsOptional()
  @IsString()
  @MaxLength(100, { message: 'busca muito longa' })
  busca?: string;

  @ApiPropertyOptional({
    description:
      'Código de indicação de quem indicou, inteiro ou só o começo (o código que vai no link)',
  })
  @Transform(vazioComoAusente)
  @IsOptional()
  @IsString()
  @MaxLength(20, { message: 'codigo muito longo' })
  codigo?: string;

  @ApiPropertyOptional({ enum: ORIGENS_DA_INDICACAO })
  @Transform(vazioComoAusente)
  @IsOptional()
  @IsIn(ORIGENS_DA_INDICACAO, { message: 'origem deve ser APP ou LINK' })
  origem?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @IsString()
  pagina?: string;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @IsString()
  porPagina?: string;
}
