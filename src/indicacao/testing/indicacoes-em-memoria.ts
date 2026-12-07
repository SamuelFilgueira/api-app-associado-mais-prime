import type {
  FiltroDeIndicacoes,
  IndicacaoDoPainel,
  IndicacaoRepository,
  Indicador,
  NovaIndicacao,
} from 'src/indicacao/repositories/indicacao.repository';

interface IndicacaoGuardada extends IndicacaoDoPainel {
  indicadorId: number;
  ipAddress: string | null;
  userAgent: string | null;
}

/** Como a collation `utf8mb4_unicode_ci`: sem maiúsculas e sem acentos. */
function semAcento(valor: string): string {
  return valor.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

function contem(valor: string | null, trecho: string): boolean {
  return valor !== null && semAcento(valor).includes(semAcento(trecho));
}

/**
 * Dublê do `IndicacaoRepository` para testes de unidade e de segurança:
 * mesma semântica (um código por associado, código nunca repetido, busca
 * por qualquer campo, mais recente primeiro). Os índices únicos e a
 * collation de verdade são cobertos em
 * `test/integracao/indicacao.integration-spec.ts`.
 */
export class IndicacoesEmMemoria {
  readonly indicacoes: IndicacaoGuardada[] = [];
  readonly usuarios = new Map<number, Indicador>();
  /** userId → código de indicação. */
  readonly codigos = new Map<number, string>();
  private proximoId = 1;

  comoRepositorio(): IndicacaoRepository {
    return this as unknown as IndicacaoRepository;
  }

  /** Cadastra um associado; com `codigo`, ele já nasce com código. */
  comAssociado(
    associado: Partial<Indicador> & { id: number; codigo?: string },
  ): this {
    const { codigo, ...dados } = associado;
    this.usuarios.set(associado.id, {
      nome: `Associado ${associado.id}`,
      cpf: String(associado.id).padStart(11, '0'),
      baseOrigin: 'MAIS_PRIME',
      ativo: true,
      ...dados,
    });
    if (codigo) this.codigos.set(associado.id, codigo);
    return this;
  }

  indicador(id: number): Promise<Indicador | null> {
    return Promise.resolve(this.usuarios.get(id) ?? null);
  }

  indicadorPorCodigo(codigo: string): Promise<Indicador | null> {
    const dono = [...this.codigos].find(([, c]) => c === codigo);
    return Promise.resolve(dono ? (this.usuarios.get(dono[0]) ?? null) : null);
  }

  codigoDoAssociado(userId: number): Promise<string | null> {
    return Promise.resolve(this.codigos.get(userId) ?? null);
  }

  reservarCodigo(userId: number, codigo: string): Promise<string | null> {
    const existente = this.codigos.get(userId);
    if (existente) return Promise.resolve(existente);
    if ([...this.codigos.values()].includes(codigo)) {
      return Promise.resolve(null);
    }
    this.codigos.set(userId, codigo);
    return Promise.resolve(codigo);
  }

  criar(nova: NovaIndicacao): Promise<{ id: number }> {
    const id = this.proximoId++;
    this.indicacoes.push({
      id,
      origem: nova.origem,
      baseOrigin: nova.baseOrigin,
      nome: nova.nome,
      telefone: nova.telefone,
      placa: nova.placa,
      email: nova.email,
      indicadorCodigo: nova.indicadorCodigo,
      indicadorId: nova.indicador.id,
      indicadorNome: nova.indicador.nome,
      indicadorCpf: nova.indicador.cpf,
      criadoEm: nova.criadoEm,
      ipAddress: nova.ip,
      userAgent: nova.userAgent,
    });
    return Promise.resolve({ id });
  }

  listar(
    filtro: FiltroDeIndicacoes,
    pular: number,
    quantidade: number,
  ): Promise<{ total: number; itens: IndicacaoDoPainel[] }> {
    const { busca } = filtro;
    const encontradas = this.indicacoes
      .filter(
        (i) =>
          (!filtro.codigo || i.indicadorCodigo.startsWith(filtro.codigo)) &&
          (!filtro.origem || i.origem === filtro.origem) &&
          (!busca ||
            contem(i.nome, busca.texto) ||
            contem(i.indicadorNome, busca.texto) ||
            (!!busca.placa && contem(i.placa, busca.placa)) ||
            (!!busca.telefone && i.telefone.includes(busca.telefone)) ||
            (!!busca.cpf && i.indicadorCpf === busca.cpf) ||
            (!!busca.codigo && i.indicadorCodigo === busca.codigo)),
      )
      .sort(
        (a, b) => b.criadoEm.getTime() - a.criadoEm.getTime() || b.id - a.id,
      );

    return Promise.resolve({
      total: encontradas.length,
      itens: encontradas
        .slice(pular, pular + quantidade)
        .map(
          ({ indicadorId: _id, ipAddress: _ip, userAgent: _ua, ...publica }) =>
            publica,
        ),
    });
  }
}
