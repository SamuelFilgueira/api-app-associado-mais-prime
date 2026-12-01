import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { AuthController } from 'src/auth/controllers/auth.controller';
import { AuthService } from 'src/auth/services/auth.service';
import { MailService } from 'src/infra/mail/mail.service';
import { RegistrarFalhaDeLoginService } from 'src/auth/services/sessoes/registrar-falha-de-login.service';

/**
 * Smoke de contrato: congela o shape das respostas do AuthController.
 * O contrato HTTP do app mobile é imutável — qualquer diff aqui é regressão.
 */
describe('AuthController (contrato)', () => {
  let app: INestApplication;

  const authServiceMock = {
    validateUser: jest.fn(),
    login: jest.fn(),
    register: jest.fn(),
    resetPassword: jest.fn(),
    getUserWithPlate: jest.fn(),
  };

  const mailServiceMock = {
    sendPasswordReset: jest.fn(),
  };

  const falhaDeLoginMock = { registrar: jest.fn() };

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        { provide: AuthService, useValue: authServiceMock },
        { provide: MailService, useValue: mailServiceMock },
        { provide: RegistrarFalhaDeLoginService, useValue: falhaDeLoginMock },
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('POST /auth/login repassa o resultado de AuthService.login sem alterar o shape', async () => {
    const user = { id: 1, cpf: '12345678900', baseOrigin: 'MAIS_PRIME' };
    const loginResult = {
      access_token: 'jwt-token',
      user: { id: 1, name: 'Fulano', primeiroLogin: false },
    };
    authServiceMock.validateUser.mockResolvedValue(user);
    authServiceMock.login.mockResolvedValue(loginResult);

    const response = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ cpf: '12345678900', password: 'senha123' })
      .expect(201);

    expect(response.body).toEqual(loginResult);
    expect(authServiceMock.validateUser).toHaveBeenCalledWith(
      '12345678900',
      'senha123',
    );
    // Segundo argumento: contexto de rastreabilidade (não muda a resposta).
    expect(authServiceMock.login).toHaveBeenCalledWith(
      user,
      expect.objectContaining({ origem: 'LOGIN' }),
    );
  });

  it('POST /auth/login aceita o campo opcional `dispositivo` sem alterar a resposta', async () => {
    const user = { id: 1, cpf: '12345678900', baseOrigin: 'MAIS_PRIME' };
    authServiceMock.validateUser.mockResolvedValue(user);
    authServiceMock.login.mockResolvedValue({ access_token: 'jwt-token' });

    const response = await request(app.getHttpServer())
      .post('/auth/login')
      .set('User-Agent', 'okhttp/4.12.0')
      .send({
        cpf: '12345678900',
        password: 'senha123',
        dispositivo: { id: 'inst-1', modelo: 'SM-A546E', versaoApp: 240 },
      })
      .expect(201);

    expect(response.body).toEqual({ access_token: 'jwt-token' });
    expect(authServiceMock.login).toHaveBeenCalledWith(
      user,
      expect.objectContaining({
        origem: 'LOGIN',
        userAgent: 'okhttp/4.12.0',
        dispositivo: { id: 'inst-1', modelo: 'SM-A546E', versaoApp: 240 },
      }),
    );
  });

  it('POST /auth/login com `dispositivo` em formato inesperado não impede o login', async () => {
    authServiceMock.validateUser.mockResolvedValue({ id: 1, cpf: '1' });
    authServiceMock.login.mockResolvedValue({ access_token: 'jwt-token' });

    await request(app.getHttpServer())
      .post('/auth/login')
      .send({ cpf: '1', password: 'x', dispositivo: 'texto-qualquer' })
      .expect(201);
  });

  it('POST /auth/login com credenciais inválidas responde 401 com o corpo padrão', async () => {
    authServiceMock.validateUser.mockResolvedValue(null);

    const response = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ cpf: '12345678900', password: 'errada' })
      .expect(401);

    expect(response.body).toMatchObject({
      statusCode: 401,
      message: 'Credenciais inválidas',
    });
    // A tentativa vai para o histórico da conta (se o CPF tiver conta).
    expect(falhaDeLoginMock.registrar).toHaveBeenCalledWith(
      '12345678900',
      expect.objectContaining({ ip: expect.any(String) }),
    );
    expect(authServiceMock.login).not.toHaveBeenCalled();
  });
});
