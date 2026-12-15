import { IsNumber, IsOptional, IsString, MaxLength } from 'class-validator';

export class PostosRequestDto {
  @IsNumber()
  latitude: number;

  @IsNumber()
  longitude: number;

  @IsString()
  chassi: string;

  /**
   * Título do combustível escolhido no filtro do app; vazio = todos. Opcional:
   * versões do app que não mandam o campo recebem a lista de sempre.
   */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  tipoCombustivel?: string;

  /**
   * `distancia` (padrão), `preco` ou `economia`. Valor desconhecido é tratado
   * como `distancia` — não recusa a requisição.
   */
  @IsOptional()
  @IsString()
  @MaxLength(20)
  ordenacao?: string;
}
