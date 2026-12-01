import { IsNotEmpty, IsString, MaxLength, MinLength } from 'class-validator';
import { DispositivoNoLogin } from 'src/auth/dto/dispositivo.dto';

export class PrimeiroAcessoDto extends DispositivoNoLogin {
  @IsString()
  @IsNotEmpty()
  @MinLength(11)
  @MaxLength(14)
  cpf: string;
}
