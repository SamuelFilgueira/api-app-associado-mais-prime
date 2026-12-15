import { IsDefined, IsNotEmpty, IsString, MaxLength } from 'class-validator';

/** Corpo de `POST /rastreamento/ignicao-logica`. */
export class IgnicaoLogicaDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  chassi: string;

  /**
   * Ligar ou desligar o alerta. Aceita `true`/`false` e `1`/`0` (texto ou
   * número), como `evt_ign` da rota da M7; o valor é conferido no service.
   */
  @IsDefined()
  evt_ign: unknown;
}
