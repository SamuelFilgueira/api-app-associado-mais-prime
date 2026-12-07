import { ApiProperty } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * Dados de quem está sendo indicado: nome, telefone, placa e e-mail, todos
 * obrigatórios. O DTO só garante o formato (texto e tamanho); a regra de
 * cada campo — obrigatoriedade, DDD, padrão da placa — fica em
 * `domain/indicacao.ts` e responde 422 com `code` e `campo`, a mesma para o
 * app e para a página do link. Por isso `@IsOptional()` aqui: campo ausente
 * tem de chegar ao domínio para receber a mensagem certa.
 */
export class RegistrarIndicacaoDto {
  @ApiProperty({ example: 'Maria da Silva' })
  @IsOptional()
  @IsString({ message: 'nome deve ser um texto' })
  @MaxLength(300, { message: 'nome muito longo' })
  nome?: string;

  @ApiProperty({ example: '(21) 99999-0000', description: 'Com DDD' })
  @IsOptional()
  @IsString({ message: 'telefone deve ser um texto' })
  @MaxLength(40, { message: 'telefone muito longo' })
  telefone?: string;

  @ApiProperty({ example: 'ABC1D23' })
  @IsOptional()
  @IsString({ message: 'placa deve ser um texto' })
  @MaxLength(20, { message: 'placa muito longa' })
  placa?: string | null;

  @ApiProperty({ example: 'maria@exemplo.com' })
  @IsOptional()
  @IsString({ message: 'email deve ser um texto' })
  @MaxLength(300, { message: 'email muito longo' })
  email?: string | null;
}
