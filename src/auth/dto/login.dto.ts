import { IsString } from 'class-validator';
import { DispositivoNoLogin } from 'src/auth/dto/dispositivo.dto';

export class LoginDto extends DispositivoNoLogin {
  @IsString()
  cpf: string;

  @IsString()
  password: string;
}
