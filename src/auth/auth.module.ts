import { jwtSecret } from 'src/auth/config/auth.config';
import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { AuthService } from 'src/auth/services/auth.service';
import { AuthController } from 'src/auth/controllers/auth.controller';
import { JwtStrategy } from 'src/auth/strategies/jwt.strategy';
import { LocalStrategy } from 'src/auth/strategies/local.strategy';
import { PrimeiroLoginGuard } from 'src/auth/guards/primeiro-login.guard';
import { VALIDADE_TOKEN_APP } from 'src/auth/domain/sessao-login';
import { SessaoLoginRepository } from 'src/auth/repositories/sessao-login.repository';
import { AbrirSessaoService } from 'src/auth/services/sessoes/abrir-sessao.service';
import { VerificarSessaoService } from 'src/auth/services/sessoes/verificar-sessao.service';
import { EncerrarSessaoService } from 'src/auth/services/sessoes/encerrar-sessao.service';
import { ConsultarAcessosService } from 'src/auth/services/sessoes/consultar-acessos.service';
import { RegistrarFalhaDeLoginService } from 'src/auth/services/sessoes/registrar-falha-de-login.service';
import { SessoesController } from 'src/auth/controllers/sessoes.controller';
import { SessoesAdminController } from 'src/auth/controllers/sessoes-admin.controller';

@Module({
  imports: [
    PassportModule,
    JwtModule.register({
      secret: jwtSecret(),
      signOptions: { expiresIn: VALIDADE_TOKEN_APP },
    }),
  ],
  providers: [
    AuthService,
    JwtStrategy,
    LocalStrategy,
    PrimeiroLoginGuard,
    // Rastreabilidade de login (docs/RASTREABILIDADE_LOGIN.md)
    SessaoLoginRepository,
    AbrirSessaoService,
    VerificarSessaoService,
    EncerrarSessaoService,
    ConsultarAcessosService,
    RegistrarFalhaDeLoginService,
  ],
  controllers: [AuthController, SessoesController, SessoesAdminController],
  // `EncerrarSessaoService`: a troca de senha (módulo associado) derruba sessões.
  exports: [AuthService, PrimeiroLoginGuard, EncerrarSessaoService],
})
export class AuthModule {}
