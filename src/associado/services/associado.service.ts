import { SGA_BASE_URL } from 'src/integrations/hinova/hinova.constants';
import * as bcrypt from 'bcrypt';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { AuthService } from 'src/auth/services/auth.service';
import type { ContextoDeAcesso } from 'src/auth/domain/sessao-login';
import { EncerrarSessaoService } from 'src/auth/services/sessoes/encerrar-sessao.service';
import { revogacaoNaTrocaDeSenha } from 'src/auth/domain/sessao-login';
import { FileUploadService } from 'src/infra/storage/file-upload.service';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/database/prisma.service';
import { UpdateAssociadoDto } from 'src/associado/dto/update-associado.dto';
import { BaseOrigin } from 'src/shared/token-resolver.service';
import { TENANT } from 'src/config/tenant.config';
import { SgaAuthService } from 'src/integrations/hinova/sga-auth.service';
import { LimitadorService } from 'src/infra/rate-limit/limitador.service';
import { chavesDoIdentificador } from 'src/infra/rate-limit/rate-limit.chaves';
import { InfraError } from 'src/shared/erros/erros';
import {
  algumVeiculoPermiteAcesso,
  associadoPendenteDePagamento,
  associadoPodeAcessarApp,
  situacaoAssociadoPermiteAcesso,
} from 'src/associado/helpers/acesso-app.helper';

/** Campos da resposta do SGA usados para classificar instabilidade. */
type RespostaSga = { status: number; data: unknown };

/**
 * Mensagem neutra exibida ao usuário quando o SGA está instável (rede, 5xx,
 * token bloqueado pela Hinova, corpo inesperado). Não revela o vendor nem
 * sugere problema no cadastro do associado.
 */
const MSG_SGA_INDISPONIVEL =
  'Não foi possível validar seus dados neste momento devido a uma indisponibilidade temporária do sistema. Por favor, tente novamente em alguns minutos.';

/** Resposta atual do app para associado em situação sem acesso (403). */
const MSG_ASSOCIADO_SEM_PERMISSAO =
  'Associado sem permissão para acessar a aplicação';

/** Nenhuma resposta da API serializa o hash da senha. */
const SEM_HASH_DE_SENHA = { passwordHash: true } as const;

@Injectable()
export class AssociadoService {
  private readonly logger = new Logger(AssociadoService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly authService: AuthService,
    private readonly fileUploadService: FileUploadService,
    private readonly sgaAuthService: SgaAuthService,
    private readonly sessoes: EncerrarSessaoService,
    private readonly limitador: LimitadorService,
  ) {}

  /**
   * Troca a senha do usuário autenticado
   * @param id ID do usuário
   * @param newPassword Nova senha
   */
  /**
   * Troca a senha de um usuário do app. `ator` identifica quem pediu a troca
   * (usuário do painel no reset, ou o próprio associado) e vai para a
   * auditoria `UserPasswordChangeLog` + log estruturado.
   */
  async changePassword(
    id: number,
    newPassword: string,
    ator?: PasswordChangeActor,
  ) {
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user) {
      throw new NotFoundException('Usuário não encontrado');
    }

    // Validar força da senha
    if (!newPassword || newPassword.length < 6) {
      throw new BadRequestException('Senha deve ter no mínimo 6 caracteres');
    }

    const newPasswordHash = await bcrypt.hash(newPassword, 10);

    // Reset feito por outra pessoa (painel/ADMIN): libera o login do CPF.
    // Quem pede o reset quase sempre já estourou o limite de tentativas, e
    // sem isto a senha nova — certa — seguia recusada (429) até a janela
    // vencer. Antes de gravar a senha: se falhar, nada muda.
    if (
      revogacaoNaTrocaDeSenha(id, ator).motivo === 'SENHA_REDEFINIDA_POR_ADMIN'
    ) {
      await this.liberarLogin(user.id, user.cpf);
    }

    // Rastreabilidade de login: derruba os outros aparelhos (o próprio
    // associado mantém o atual; painel/ADMIN derrubam todos). Antes de gravar
    // a senha: se falhar, nada muda e o erro chega ao chamador.
    await this.sessoes.aposTrocaDeSenha(id, ator, {
      ip: ator?.ipAddress,
      userAgent: ator?.userAgent,
    });

    await this.prisma.user.update({
      where: { id },
      data: {
        passwordHash: newPasswordHash,
        primeiroLogin: false, // Marcar que não é mais primeiro login
        updatedAt: new Date(),
      },
    });

    await this.registrarTrocaDeSenha(
      { id: user.id, cpf: user.cpf, email: user.email, name: user.name },
      ator,
    );

    return {
      message: 'Senha alterada com sucesso',
      primeiroLogin: false,
    };
  }

  /**
   * Zera as tentativas de login contadas para o CPF (política
   * `autenticacao`). Com o Redis fora a contagem de lá não pode ser apagada
   * e voltaria a bloquear: o reset falha (503) e o operador repete, em vez
   * de receber um "sucesso" que deixa a conta travada.
   */
  private async liberarLogin(userId: number, cpf: string): Promise<void> {
    let liberadas: number;
    try {
      liberadas = await this.limitador.zerar(
        chavesDoIdentificador('autenticacao', cpf),
      );
    } catch (erro) {
      throw new InfraError(
        'redis',
        'Não foi possível liberar o login do associado agora. Tente novamente em instantes.',
        erro,
      );
    }
    if (liberadas > 0) {
      this.logger.warn(
        `Tentativas de login zeradas pelo reset de senha | userId=${userId} cpf=${maskCpf(cpf)}`,
      );
    }
  }

  /**
   * Auditoria da troca de senha. Nunca lança: a senha já foi trocada e a
   * falha de auditoria não pode desfazer nem esconder isso do chamador.
   */
  private async registrarTrocaDeSenha(
    alvo: {
      id: number;
      cpf: string;
      email: string | null;
      name: string | null;
    },
    ator?: PasswordChangeActor,
  ): Promise<void> {
    const origem: PasswordChangeOrigem = ator?.adminRole
      ? 'PAINEL_ADMIN'
      : 'APP';
    const doPainel = origem === 'PAINEL_ADMIN';
    const adminPanelUserId =
      doPainel && ator?.userId != null ? Number(ator.userId) || null : null;
    const adminPanelUserEmail = doPainel ? (ator?.email ?? null) : null;
    const adminPanelUserRole = doPainel ? (ator?.adminRole ?? null) : null;

    const meta = JSON.stringify({
      origem,
      userId: alvo.id,
      userCpf: maskCpf(alvo.cpf),
      adminPanelUserId,
      adminPanelUserEmail,
      adminPanelUserRole,
      ip: ator?.ipAddress ?? null,
    });

    this.logger.warn(
      doPainel
        ? `Senha de usuário do app redefinida pelo painel administrativo | ${meta}`
        : `Senha alterada pelo próprio usuário do app | ${meta}`,
    );

    try {
      await this.prisma.userPasswordChangeLog.create({
        data: {
          userId: alvo.id,
          userCpf: alvo.cpf,
          userEmail: alvo.email,
          userName: alvo.name,
          origem,
          adminPanelUserId,
          adminPanelUserEmail,
          adminPanelUserRole,
          ipAddress: ator?.ipAddress?.slice(0, 45) ?? null,
          userAgent: ator?.userAgent?.slice(0, 500) ?? null,
        },
      });
    } catch (error) {
      this.logger.error(
        `Falha ao gravar auditoria de troca de senha | ${meta} | erro=${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  async primeiroAcesso(rawCpf: string, contexto?: ContextoDeAcesso) {
    const contextoDoLogin = { ...contexto, origem: 'PRIMEIRO_ACESSO' as const };
    const cpf = rawCpf?.replace(/\D/g, '');

    if (!cpf) {
      throw new BadRequestException('CPF é obrigatório');
    }

    const existingUser = await this.prisma.user.findFirst({
      where: {
        OR: [{ cpf }, { cpf: rawCpf }],
      },
    });

    if (existingUser) {
      if (!existingUser.primeiroLogin) {
        // Usuário já concluiu o primeiro acesso normalmente
        throw new ConflictException('Usuário já cadastrado');
      }

      // Cadastro parcial de tentativa anterior: redefine a senha padrão (CPF)
      // e devolve um token válido para que o app prossiga normalmente.
      this.logger.warn(
        `[PrimeiroAcesso] Usuário parcialmente cadastrado detectado para CPF ${cpf} (id=${existingUser.id}). Reativando fluxo.`,
      );
      const passwordHash = await bcrypt.hash(cpf, 10);
      await this.prisma.user.update({
        where: { id: existingUser.id },
        data: { passwordHash, updatedAt: new Date() },
      });
      const loginResult = await this.authService.login(
        { cpf, id: existingUser.id },
        contextoDoLogin,
      );
      return {
        message: 'Associado cadastrado com sucesso',
        access_token: loginResult.access_token,
        primeiroLogin: true,
      };
    }

    const baseOrigin = await this.detectBaseOrigin(cpf);

    const url = `${SGA_BASE_URL}/associado/buscar/${cpf}`;

    let response;
    try {
      response = await this.callSgaWithRetry(
        baseOrigin,
        {
          method: 'GET',
          url,
          validateStatus: () => true,
          compartilharEmVoo: true,
        },
        `buscar associado CPF=${cpf}`,
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `[PrimeiroAcesso] Todas as tentativas de consulta ao SGA falharam para CPF ${cpf}: ${msg}`,
      );
      throw new InternalServerErrorException(MSG_SGA_INDISPONIVEL);
    }

    if (response.status >= 500) {
      this.logger.error(
        `[PrimeiroAcesso] SGA retornou HTTP ${response.status} após todas as tentativas para CPF ${cpf}`,
      );
      throw new InternalServerErrorException(MSG_SGA_INDISPONIVEL);
    }

    // 401/403 (token bloqueado pela Hinova) ou 2xx sem JSON: instabilidade do
    // SGA, não CPF inválido. Mantém o 400 (contrato do app) e troca só o texto.
    if (this.respostaSgaIndisponivel(response as RespostaSga)) {
      this.logger.error(
        `[PrimeiroAcesso] SGA respondeu HTTP ${response.status} (indisponibilidade/bloqueio) para CPF ${cpf}`,
      );
      throw new BadRequestException(MSG_SGA_INDISPONIVEL);
    }

    const data = response?.data;

    if (
      response.status >= 400 ||
      data?.mensagem === 'Não aceitável' ||
      data?.error?.some((msg: string) =>
        msg.includes('Associado não encontrado'),
      ) ||
      !associadoPodeAcessarApp(data?.descricao_situacao, data?.veiculos)
    ) {
      throw new BadRequestException('Cpf de associado inválido para cadastro');
    }

    const {
      cpf: apiCpf,
      nome,
      email,
      cep,
      logradouro,
      bairro,
      cidade,
      numero,
    } = data || {};

    if (!apiCpf || !nome || !email) {
      this.logger.warn(
        `[PrimeiroAcesso] Cadastro do associado no SGA sem cpf/nome/email para CPF ${cpf} (base ${baseOrigin})`,
      );
      throw new BadRequestException(
        'Dados do associado incompletos na API externa',
      );
    }

    const addressParts = [logradouro, numero, bairro, cidade].filter(Boolean);
    const address = addressParts.join(' ');

    const user = await this.authService.register({
      name: nome,
      email,
      cpf,
      password: cpf,
      cep,
      address,
      primeiroLogin: true,
      baseOrigin,
    });

    // Gerar token JWT para login automático
    const loginResult = await this.authService.login(
      { cpf, id: user.id },
      contextoDoLogin,
    );

    return {
      message: 'Associado cadastrado com sucesso',
      access_token: loginResult.access_token,
      primeiroLogin: true,
    };
  }

  private async detectBaseOrigin(cpf: string): Promise<BaseOrigin> {
    const url = `${SGA_BASE_URL}/associado/buscar/${cpf}`;

    // Check cache in DB first
    try {
      const existing = await this.prisma.user.findFirst({ where: { cpf } });
      if (existing?.baseOrigin) {
        return existing.baseOrigin;
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'erro desconhecido';
      this.logger.warn(
        `Falha ao buscar baseOrigin no banco para cpf ${cpf}: ${message}`,
      );
      // continue to try external calls
    }

    // Tenta cada base sequencialmente com retry automático
    const bases: BaseOrigin[] = TENANT.baseNames;
    // Se alguma base falhou (rede, 5xx, 401/403, corpo inesperado), não dá
    // para afirmar que o CPF não existe: a mensagem deve ser de instabilidade.
    let houveFalhaSga = false;
    for (const base of bases) {
      try {
        const response = await this.callSgaWithRetry(
          base,
          {
            method: 'GET',
            url,
            validateStatus: () => true,
            timeout: 20000,
            compartilharEmVoo: true,
          },
          `detectBaseOrigin CPF=${cpf} base=${base}`,
        );
        if (response.status === 200) {
          return base;
        }
        if (this.respostaSgaIndisponivel(response as RespostaSga)) {
          houveFalhaSga = true;
          this.logger.warn(
            `[DetectBase] Base ${base} respondeu HTTP ${response.status} (indisponibilidade/bloqueio) para CPF ${cpf}`,
          );
        }
      } catch (err: unknown) {
        houveFalhaSga = true;
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.error(
          `[DetectBase] Falha ao consultar base ${base} para CPF ${cpf} após todas as tentativas: ${msg}`,
        );
        // Continua para a próxima base antes de desistir
      }
    }

    // Mantém NotFoundException (404) nos dois casos para não alterar o
    // contrato com o app; só o texto muda.
    if (houveFalhaSga) {
      throw new NotFoundException(MSG_SGA_INDISPONIVEL);
    }
    throw new NotFoundException(
      'CPF não localizado no cadastro de associados. Verifique o número informado.',
    );
  }

  /**
   * Resposta do SGA que indica instabilidade/bloqueio, e não uma resposta de
   * negócio sobre o CPF: 401/403 (token inválido ou bloqueado pela Hinova),
   * 5xx, ou 2xx cujo corpo não é JSON (ex.: página HTML de erro do proxy).
   */
  private respostaSgaIndisponivel(response: RespostaSga): boolean {
    const { status, data } = response;
    if (status === 401 || status === 403 || status >= 500) return true;
    return status < 400 && (data === null || typeof data !== 'object');
  }

  async verificarSituacao(rawCpf: string) {
    const cpf = rawCpf?.replace(/\D/g, '');

    if (!cpf) {
      throw new BadRequestException('CPF é obrigatório');
    }

    const baseOrigin = await this.detectBaseOrigin(cpf);
    const url = `${SGA_BASE_URL}/buscar/situacao-associado/${cpf}`;

    let response;
    try {
      response = await this.sgaAuthService.executeRequestWithAuth(baseOrigin, {
        method: 'GET',
        url,
        validateStatus: () => true,
        compartilharEmVoo: true,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `Erro ao consultar SGA para verificar situação (CPF ${cpf}): ${msg}`,
      );
      throw new InternalServerErrorException(MSG_SGA_INDISPONIVEL);
    }

    // Instabilidade/bloqueio do SGA não é falta de permissão do associado.
    // Mantém o 403 (contrato do app) e troca só o texto.
    if (this.respostaSgaIndisponivel(response as RespostaSga)) {
      this.logger.error(
        `[VerificarSituacao] SGA respondeu HTTP ${response.status} (indisponibilidade/bloqueio) para CPF ${cpf}`,
      );
      throw new ForbiddenException(MSG_SGA_INDISPONIVEL);
    }

    const data = response?.data;

    if (response.status >= 400 || data?.mensagem === 'Não aceitável') {
      throw new ForbiddenException(MSG_ASSOCIADO_SEM_PERMISSAO);
    }

    if (associadoPendenteDePagamento(data?.descricao)) {
      // PENDENTE DE PAGAMENTO: só acessa se algum veículo estiver em situação
      // que dá acesso ao app (o app restringe cada veículo pela situação dele).
      const temVeiculoComAcesso = await this.pendenteTemVeiculoComAcesso(
        baseOrigin,
        cpf,
      );
      if (!temVeiculoComAcesso) {
        this.logger.warn(
          `[VerificarSituacao] Associado PENDENTE DE PAGAMENTO sem veículo em situação com acesso ao app (CPF ${maskCpf(cpf)})`,
        );
        throw new ForbiddenException(MSG_ASSOCIADO_SEM_PERMISSAO);
      }
    } else if (!situacaoAssociadoPermiteAcesso(data?.descricao)) {
      throw new ForbiddenException(MSG_ASSOCIADO_SEM_PERMISSAO);
    }

    return {
      situacao: data?.descricao,
      mensagem: data?.mensagem || 'Situação verificada com sucesso',
    };
  }

  /**
   * Para associado PENDENTE DE PAGAMENTO: consulta os veículos no SGA e diz se
   * ao menos um está em situação que dá acesso ao app. Instabilidade do SGA
   * segue o mesmo contrato de `verificarSituacao` (500 em falha de rede, 403
   * com mensagem neutra em bloqueio/corpo inesperado).
   */
  private async pendenteTemVeiculoComAcesso(
    baseOrigin: BaseOrigin,
    cpf: string,
  ): Promise<boolean> {
    let response;
    try {
      response = await this.callSgaWithRetry(
        baseOrigin,
        {
          method: 'GET',
          url: `${SGA_BASE_URL}/associado/buscar/${cpf}`,
          validateStatus: () => true,
          compartilharEmVoo: true,
        },
        `buscar veículos do associado pendente CPF=${maskCpf(cpf)}`,
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `[VerificarSituacao] Erro ao consultar veículos no SGA (CPF ${maskCpf(cpf)}): ${msg}`,
      );
      throw new InternalServerErrorException(MSG_SGA_INDISPONIVEL);
    }

    if (this.respostaSgaIndisponivel(response as RespostaSga)) {
      this.logger.error(
        `[VerificarSituacao] SGA respondeu HTTP ${response.status} (indisponibilidade/bloqueio) ao buscar veículos (CPF ${maskCpf(cpf)})`,
      );
      throw new ForbiddenException(MSG_SGA_INDISPONIVEL);
    }

    if (response.status >= 400) return false;
    return algumVeiculoPermiteAcesso(response.data?.veiculos);
  }

  async findById(id: number) {
    const associado = await this.prisma.user.findUnique({
      where: { id },
      omit: SEM_HASH_DE_SENHA,
    });

    if (!associado) {
      throw new NotFoundException('Associado não encontrado');
    }

    return associado;
  }

  async findByCpf(rawCpf: string) {
    const cpf = rawCpf?.replace(/\D/g, '');

    if (!cpf) {
      throw new BadRequestException('CPF é obrigatório');
    }

    const associado = await this.prisma.user.findFirst({
      where: {
        OR: [{ cpf }, { cpf: rawCpf }],
      },
      omit: SEM_HASH_DE_SENHA,
    });

    if (!associado) {
      throw new NotFoundException('Associado não encontrado');
    }

    return associado;
  }

  async findVehiclesByCpf(rawCpf: string) {
    const cpf = rawCpf?.replace(/\D/g, '');

    if (!cpf) {
      throw new BadRequestException('CPF é obrigatório');
    }

    const associado = await this.prisma.user.findFirst({
      where: {
        OR: [{ cpf }, { cpf: rawCpf }],
      },
      select: {
        id: true,
        cpf: true,
      },
    });

    if (!associado) {
      throw new NotFoundException('Associado não encontrado');
    }

    const vehicles = await this.prisma.userVehicle.findMany({
      where: {
        userId: associado.id,
      },
      orderBy: {
        id: 'desc',
      },
    });

    return {
      userId: associado.id,
      cpf: associado.cpf,
      vehicles,
    };
  }

  async updateAssociado(
    id: number,
    data: UpdateAssociadoDto,
    profilePhoto?: Express.Multer.File,
  ) {
    if (!id) throw new NotFoundException('ID do associado é obrigatório');

    const associado = await this.prisma.user.findUnique({
      where: { id },
    });

    if (!associado) {
      throw new NotFoundException('Associado não encontrado');
    }

    // Só os campos do DTO chegam ao banco: nada de CPF, papel, base ou hash
    // vindos do cliente.
    const alteracoes: Prisma.userUpdateInput = {};
    if (data.name !== undefined) alteracoes.name = data.name;
    if (data.email !== undefined) alteracoes.email = data.email;
    if (data.cep !== undefined) alteracoes.cep = data.cep;
    if (data.address !== undefined) alteracoes.address = data.address;

    // Se uma nova foto foi enviada, processa e salva
    if (profilePhoto) {
      // Remove a foto antiga se existir
      if (associado.profilePhotoUrl) {
        await this.fileUploadService.deleteProfilePhoto(
          associado.profilePhotoUrl,
        );
      }

      // Salva a nova foto e obtém o caminho (definido pelo servidor)
      alteracoes.profilePhotoUrl =
        await this.fileUploadService.uploadProfilePhoto(profilePhoto);
    }

    return this.prisma.user.update({
      where: { id },
      data: alteracoes,
      omit: SEM_HASH_DE_SENHA,
    });
  }

  // ---------------------------------------------------------------------------
  // Helpers de resiliência
  // ---------------------------------------------------------------------------

  /**
   * Determina se um erro é transitório (rede, timeout, 5xx), ou seja, elegível
   * para retry automático.
   */
  private isTransientError(err: any): boolean {
    const message: string = err?.message ?? '';
    const transientCodes = [
      'ECONNRESET',
      'ECONNREFUSED',
      'ETIMEDOUT',
      'ENOTFOUND',
      'EAI_AGAIN',
      'ECONNABORTED',
    ];
    if (transientCodes.some((code) => message.includes(code))) return true;
    if (message.toLowerCase().includes('network request failed')) return true;
    if (message.toLowerCase().includes('timeout')) return true;
    // Axios pode empacotar o status HTTP em err.response.status
    const status: number | undefined = err?.response?.status;
    if (status !== undefined && status >= 500) return true;
    return false;
  }

  /**
   * Executa uma chamada ao SGA com retry automático e exponential backoff.
   * Também trata respostas 5xx como falhas transitórias.
   *
   * @param baseOrigin Base de origem do associado
   * @param config     Configuração da requisição axios
   * @param label      Rótulo para os logs (ex.: 'buscar associado')
   * @param maxAttempts Número máximo de tentativas (padrão: 3)
   * @param baseDelayMs Atraso base em ms para o backoff (padrão: 1 000 ms)
   */
  private async callSgaWithRetry(
    baseOrigin: BaseOrigin,
    config: Parameters<SgaAuthService['executeRequestWithAuth']>[1],
    label: string,
    maxAttempts = 3,
    baseDelayMs = 1000,
  ) {
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const start = Date.now();
      try {
        const response = await this.sgaAuthService.executeRequestWithAuth(
          baseOrigin,
          config,
        );
        const elapsed = Date.now() - start;

        if (response.status >= 500) {
          this.logger.warn(
            `[SGA Retry] ${label} – tentativa ${attempt}/${maxAttempts} retornou HTTP ${response.status} em ${elapsed}ms`,
          );
          if (attempt < maxAttempts) {
            const delay = baseDelayMs * Math.pow(2, attempt - 1);
            this.logger.log(
              `[SGA Retry] Aguardando ${delay}ms antes da tentativa ${attempt + 1}…`,
            );
            await new Promise((resolve) => setTimeout(resolve, delay));
            continue;
          }
          // Esgotou as tentativas com 5xx – retorna para o caller decidir
          return response;
        }

        if (attempt > 1) {
          this.logger.log(
            `[SGA Retry] ${label} – sucesso na tentativa ${attempt} em ${elapsed}ms`,
          );
        }
        return response;
      } catch (err: unknown) {
        lastError = err;
        const elapsed = Date.now() - start;
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          `[SGA Retry] ${label} – tentativa ${attempt}/${maxAttempts} falhou em ${elapsed}ms: ${msg}`,
        );

        if (attempt < maxAttempts && this.isTransientError(err)) {
          const delay = baseDelayMs * Math.pow(2, attempt - 1);
          this.logger.log(
            `[SGA Retry] Aguardando ${delay}ms antes da tentativa ${attempt + 1}…`,
          );
          await new Promise((resolve) => setTimeout(resolve, delay));
        } else {
          break;
        }
      }
    }

    throw lastError;
  }
}

export type PasswordChangeOrigem = 'PAINEL_ADMIN' | 'APP';

/** Quem pediu a troca de senha (extraído do JWT e da requisição). */
export interface PasswordChangeActor {
  /** `sub` do JWT: id do AdminPanelUser (painel) ou do usuário do app. */
  userId?: number | string;
  email?: string;
  /** Presente só em tokens do painel administrativo. */
  adminRole?: string;
  ipAddress?: string;
  userAgent?: string;
  /** Sessão de login do token (claim `sid`); ausente em token antigo. */
  sessaoId?: string;
}

/** CPF mascarado para log (***.***.123-45). */
function maskCpf(cpf: string): string {
  const digitos = (cpf ?? '').replace(/\D/g, '');
  return digitos.length === 11
    ? `***.***.${digitos.slice(6, 9)}-${digitos.slice(9)}`
    : '***';
}
