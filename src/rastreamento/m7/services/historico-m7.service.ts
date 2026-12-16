import { m7ApiBaseUrl } from 'src/rastreamento/m7/constants/m7.constants';
import {
  BadGatewayException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import axios from 'axios';
import type { Writable } from 'stream';
import { M7_GEOCODE_CONFIG } from 'src/config/m7-geocode.config';
import { CacheService } from 'src/infra/cache/cache.service';
import { baseTag } from 'src/shared/log.util';
import { BaseOrigin } from 'src/shared/token-resolver.service';
import {
  M7ConsultaVeiculoResponse,
  M7HistoricoApiResponse,
  M7TrajetosApiResponse,
} from '../interfaces/m7-historico.interface';
import {
  HistoricoM7ContestacaoPdfDataDto,
  HistoricoM7ContestacaoV2CabecalhoDto,
  HistoricoM7PdfDataDto,
  HistoricoM7ResumoResponseDto,
  HistoricoM7RotasResponseDto,
} from '../dto/historico-m7-response.dto';
import {
  filtrarHistoricoPorPeriodo,
  filtrarTrajetosPorPeriodo,
  M7BuscaPeriodoOptions,
  shiftIsoDate,
  toDateTimeParam,
  validarPeriodoMaximoContestacao,
} from '../helpers/historico-m7-utils.helper';
import {
  amostrarPontosPorIntervalo,
  sanitizarPontosGpsEmBlocos,
} from '../helpers/m7-gps-sanitizer.helper';
import { cederEventLoop } from 'src/rastreamento/helpers/ceder-event-loop';
import { ErroDeAplicacao } from 'src/shared/erros/erros';
import { ContestacaoV2PdfKitService } from '../pdf/contestacao-v2-pdfkit.service';
import { HistoricoPdfM7Service } from '../pdf/historico-pdf-m7.service';
import {
  ContextoGeocode,
  M7ReverseGeocodeService,
  PreparoContestacao,
  ReverseGeocodeItem,
} from './m7-reverse-geocode.service';
import { M7ViagensBuilderService } from './m7-viagens-builder.service';
import { RastreamentoM7 } from './rastreamento-m7';

const M7_REQUEST_TIMEOUT = 50_000;

/**
 * Por quanto tempo o código do monitorado (e a placa) de um chassi é
 * reaproveitado. As telas de histórico pedem o resumo, as rotas e cada troca
 * de período em sequência; sem isso, toda requisição começava com uma ida à
 * `ultima-posicao` da M7 só para descobrir o mesmo código.
 */
export const TTL_DO_MONITORADO_SEG = 600;

/** Linhas do PDF de contestação V2 escritas entre uma cessão do event loop e outra. */
const LINHAS_PDF_POR_BLOCO = 100;

/** Resultado da fase 1 do PDF de contestação V2 (antes de qualquer byte na resposta). */
export interface ContestacaoV2Preparada {
  cabecalho: HistoricoM7ContestacaoV2CabecalhoDto;
  preparo: PreparoContestacao;
  contexto: ContextoGeocode;
  pontosRaw: number;
  inicioMs: number;
  tempos: { msM7Veiculo: number; msM7Historico: number; msPreparo: number };
}

@Injectable()
export class HistoricoM7Service {
  private readonly logger = new Logger(HistoricoM7Service.name);

  constructor(
    private readonly pdfService: HistoricoPdfM7Service,
    private readonly contestacaoPdfKitService: ContestacaoV2PdfKitService,
    private readonly reverseGeocodeService: M7ReverseGeocodeService,
    private readonly viagensBuilderService: M7ViagensBuilderService,
    private readonly rastreamentoM7: RastreamentoM7,
    private readonly cache: CacheService,
  ) {}

  // ---------------------------------------------------------------------------
  // Token: delegado ao RastreamentoM7 (cache único por base — antes havia
  // um segundo login/timer duplicado aqui, com estado divergente)
  // ---------------------------------------------------------------------------

  private executarComReautenticacao<T>(
    baseOrigin: BaseOrigin,
    request: (token: string) => Promise<{ status: number; data: T }>,
  ): Promise<T> {
    return this.rastreamentoM7.executarComReautenticacao(baseOrigin, request);
  }

  // ---------------------------------------------------------------------------
  // M7 API calls
  // ---------------------------------------------------------------------------

  private async consultarVeiculo(
    cnpj: string,
    chassi: string,
    baseOrigin: BaseOrigin,
  ): Promise<M7ConsultaVeiculoResponse> {
    const url = `${m7ApiBaseUrl()}api/veiculos/consulta`;
    try {
      const data = await this.executarComReautenticacao(baseOrigin, (token) =>
        axios.post(
          url,
          { cnpj, chassi },
          {
            headers: { Authorization: `Bearer ${token}` },
            timeout: M7_REQUEST_TIMEOUT,
          },
        ),
      );
      return data as M7ConsultaVeiculoResponse;
    } catch (error) {
      if (
        error instanceof InternalServerErrorException ||
        error instanceof ErroDeAplicacao
      ) {
        throw error;
      }
      const status = axios.isAxiosError(error) ? error.response?.status : 'N/A';
      const body = axios.isAxiosError(error)
        ? JSON.stringify(error.response?.data)
        : '';
      this.logger.error(
        `[${baseOrigin}] consultarVeiculo ERRO: status=${status} body=${body} msg=${error instanceof Error ? error.message : JSON.stringify(error)}`,
      );
      throw new BadGatewayException('Falha ao consultar veículo na API M7');
    }
  }

  /**
   * Monta `veiculoData` no mesmo formato de `consultarVeiculo`, porém a partir
   * de `ultimaPosicaoM7`: `codigo` = `monitorado` (esperado pelo endpoint de
   * trajetos) e `placa` = `identificador`. A API não retorna chassi, então é
   * reaproveitado o chassi informado na requisição.
   *
   * O par código/placa fica em cache por `TTL_DO_MONITORADO_SEG`, por base,
   * CNPJ e chassi. Só código válido é guardado: veículo sem `monitorado` e
   * falha da M7 voltam a consultar a origem na requisição seguinte.
   */
  private async consultarVeiculoPorUltimaPosicao(
    cnpj: string,
    chassi: string,
    baseOrigin: BaseOrigin,
  ): Promise<M7ConsultaVeiculoResponse | null> {
    const codigoValido = (monitorado: number) =>
      Number.isFinite(monitorado) && monitorado > 0;

    const cnpjSoDigitos = String(cnpj ?? '').replace(/\D/g, '');
    const chassiDaChave = String(chassi ?? '')
      .trim()
      .toUpperCase();

    const { valor } = await this.cache.obter({
      base: baseOrigin,
      chave: `m7:monitorado:${cnpjSoDigitos}:${chassiDaChave}`,
      recurso: 'm7_monitorado',
      ttlSeg: TTL_DO_MONITORADO_SEG,
      carregar: async () => {
        const ultimaPosicao = await this.rastreamentoM7.ultimaPosicaoM7(
          cnpj,
          chassi,
          baseOrigin,
          false,
        );
        return {
          monitorado: Number(ultimaPosicao?.monitorado),
          identificador: ultimaPosicao?.identificador ?? '',
        };
      },
      guardarSe: (lido) => codigoValido(lido.monitorado),
    });

    if (!codigoValido(valor.monitorado)) {
      this.logger.warn(
        `[${baseOrigin}] ultimaPosicaoM7 sem 'monitorado' válido para chassi=${chassi}`,
      );
      return null;
    }

    return {
      veiculo: {
        codigo: valor.monitorado,
        placa: valor.identificador,
        chassi,
      },
      cliente: { codigo: 0 },
    };
  }

  private async buscarTrajetos(
    codigoVeiculo: number,
    dataInicial: string,
    dataFinal: string,
    baseOrigin: BaseOrigin,
    options?: M7BuscaPeriodoOptions,
  ): Promise<M7TrajetosApiResponse> {
    const expandirDataFinal = options?.expandirDataFinal ?? true;
    const filtrarPeriodoSelecionado =
      options?.filtrarPeriodoSelecionado ?? true;
    const dataFinalConsulta = expandirDataFinal
      ? shiftIsoDate(dataFinal, 1)
      : dataFinal;

    const endpoint = `${m7ApiBaseUrl()}api/monitorado/${codigoVeiculo}/trajetos?data_inicio=${toDateTimeParam(dataInicial)}&data_fim=${toDateTimeParam(dataFinalConsulta)}`;

    try {
      const data = await this.executarComReautenticacao(baseOrigin, (token) =>
        axios.get(endpoint, {
          headers: { Authorization: `Bearer ${token}` },
          timeout: M7_REQUEST_TIMEOUT,
        }),
      );

      const resposta = data as M7TrajetosApiResponse;
      const trajetosOriginais = Array.isArray(resposta?.trajetos)
        ? resposta.trajetos
        : [];

      if (!filtrarPeriodoSelecionado) {
        return resposta;
      }

      const trajetosFiltrados = filtrarTrajetosPorPeriodo(
        trajetosOriginais,
        dataInicial,
        dataFinal,
      );

      if (trajetosFiltrados.length !== trajetosOriginais.length) {
        this.logger.debug(
          `[${baseOrigin}] buscarTrajetos filtro período aplicado: ${trajetosOriginais.length} → ${trajetosFiltrados.length} (janela UI ${dataInicial}..${dataFinal})`,
        );
      }

      return {
        ...resposta,
        trajetos: trajetosFiltrados,
      };
    } catch (error) {
      if (
        error instanceof InternalServerErrorException ||
        error instanceof ErroDeAplicacao
      ) {
        throw error;
      }
      const status = axios.isAxiosError(error) ? error.response?.status : 'N/A';
      const body = axios.isAxiosError(error)
        ? JSON.stringify(error.response?.data)
        : '';
      this.logger.error(
        `[${baseOrigin}] buscarTrajetos ERRO: status=${status} body=${body} msg=${error instanceof Error ? error.message : JSON.stringify(error)}`,
      );
      throw new BadGatewayException('Falha ao buscar trajetos na API M7');
    }
  }

  private async buscarHistoricoGps(
    codigoVeiculo: number,
    dataInicial: string,
    dataFinal: string,
    baseOrigin: BaseOrigin,
    options?: M7BuscaPeriodoOptions,
  ): Promise<M7HistoricoApiResponse> {
    const expandirDataFinal = options?.expandirDataFinal ?? true;
    const filtrarPeriodoSelecionado =
      options?.filtrarPeriodoSelecionado ?? true;
    const dataFinalConsulta = expandirDataFinal
      ? shiftIsoDate(dataFinal, 1)
      : dataFinal;

    const endpoint = `${m7ApiBaseUrl()}api/historico/${dataInicial}/${dataFinalConsulta}/${codigoVeiculo}`;

    try {
      const data = await this.executarComReautenticacao(baseOrigin, (token) =>
        axios.get(endpoint, {
          headers: { Authorization: `Bearer ${token}` },
          timeout: M7_REQUEST_TIMEOUT,
        }),
      );

      const resposta = data as M7HistoricoApiResponse;
      const historicoOriginal = Array.isArray(resposta?.historico)
        ? resposta.historico
        : [];

      if (!filtrarPeriodoSelecionado) {
        return resposta;
      }

      const historicoFiltrado = filtrarHistoricoPorPeriodo(
        historicoOriginal,
        dataInicial,
        dataFinal,
      );

      if (historicoFiltrado.length !== historicoOriginal.length) {
        this.logger.debug(
          `[${baseOrigin}] buscarHistoricoGps filtro período aplicado: ${historicoOriginal.length} → ${historicoFiltrado.length} (janela UI ${dataInicial}..${dataFinal})`,
        );
      }

      return {
        ...resposta,
        historico: historicoFiltrado,
      };
    } catch (error) {
      if (
        error instanceof InternalServerErrorException ||
        error instanceof ErroDeAplicacao
      ) {
        throw error;
      }
      const status = axios.isAxiosError(error) ? error.response?.status : 'N/A';
      const body = axios.isAxiosError(error)
        ? JSON.stringify(error.response?.data)
        : '';
      this.logger.error(
        `[${baseOrigin}] buscarHistoricoGps ERRO: status=${status} body=${body} msg=${error instanceof Error ? error.message : JSON.stringify(error)}`,
      );
      throw new BadGatewayException('Falha ao buscar histórico GPS na API M7');
    }
  }

  // ---------------------------------------------------------------------------
  // Public orchestrators
  // ---------------------------------------------------------------------------

  async gerarPdfV2(
    cnpj: string,
    chassi: string,
    dataInicial: string,
    dataFinal: string,
    baseOrigin: BaseOrigin,
  ): Promise<Buffer> {
    const veiculoData = await this.consultarVeiculo(cnpj, chassi, baseOrigin);

    if (!veiculoData?.veiculo?.codigo) {
      throw new NotFoundException('Veículo não encontrado na plataforma M7');
    }

    const { codigo, placa, chassi: chassiM7 } = veiculoData.veiculo;

    const historicoRaw = await this.buscarHistoricoGps(
      codigo,
      dataInicial,
      dataFinal,
      baseOrigin,
    );

    const pontosRaw = Array.isArray(historicoRaw?.historico)
      ? historicoRaw.historico
      : [];

    const { viagens, dias, distanciaTotalKm, velocidadeMaxima } =
      await this.viagensBuilderService.construirViagensEDiasPorHistorico(
        pontosRaw,
        baseOrigin,
      );

    if (!viagens.length) {
      this.logger.warn(
        `[${baseOrigin}] [V2] nenhuma viagem gerada após reconstrução | pontos=${pontosRaw.length} período=${dataInicial}..${dataFinal}`,
      );
    }

    const dadosPdf: HistoricoM7PdfDataDto = {
      veiculo: { codigo, placa, chassi: chassiM7 },
      periodo: { dataInicial, dataFinal },
      resumo: {
        diasComDados: dias.length,
        totalViagens: viagens.length,
        distanciaTotalKm,
        velocidadeMaxima,
      },
      dias,
    };

    return this.pdfService.gerarPdf(dadosPdf);
  }

  async gerarPdf(
    cnpj: string,
    chassi: string,
    dataInicial: string,
    dataFinal: string,
    baseOrigin: BaseOrigin,
  ): Promise<Buffer> {
    const veiculoData = await this.consultarVeiculo(cnpj, chassi, baseOrigin);

    if (!veiculoData?.veiculo?.codigo) {
      throw new NotFoundException('Veículo não encontrado na plataforma M7');
    }

    const { codigo, placa, chassi: chassiM7 } = veiculoData.veiculo;

    const trajetosRaw = await this.buscarTrajetos(
      codigo,
      dataInicial,
      dataFinal,
      baseOrigin,
    );
    const rawList = Array.isArray(trajetosRaw?.trajetos)
      ? trajetosRaw.trajetos
      : [];

    const parseNum = (value: number | string | undefined): number => {
      const numero = Number(value ?? 0);
      return Number.isFinite(numero) ? numero : 0;
    };

    const isZeroTempo = (tempo: string | undefined): boolean => {
      if (!tempo) return true;
      return /^0{1,2}:0{1,2}:0{1,2}$/.test(tempo.trim());
    };

    const viagens = rawList.map((item) => {
      const tipo = String(item.tipo ?? '').toUpperCase();
      const tempoMovimentoBruto = String(item.tempo_movimento ?? '00:00:00');
      const tempoParadoBruto = String(item.tempo_parado ?? '00:00:00');
      const tempoTotalBruto = String(item.tempo_total ?? '00:00:00');

      const ehParado = tipo === 'PARADO' || isZeroTempo(tempoMovimentoBruto);

      return {
        origem: tipo || '—',
        saida: String(item.data_inicio ?? ''),
        destino: String(item.destino ?? '').trim(),
        chegada: String(item.data_fim ?? ''),
        distanciaKm: parseNum(item.distancia),
        tempoMovimento: `Total: ${tempoTotalBruto}`,
        tempoParado: `${ehParado ? 'Parado' : 'Viagem'}: ${
          ehParado ? tempoParadoBruto : tempoMovimentoBruto
        }`,
        tempoTotal: '',
        velocidadeMaxima: parseNum(item.velocidade_maxima),
      };
    });

    const porData = new Map<string, (typeof viagens)[number][]>();
    for (const viagem of viagens) {
      const dataBase = (viagem.saida || viagem.chegada || '').slice(0, 10);
      const data = /^\d{4}-\d{2}-\d{2}$/.test(dataBase) ? dataBase : 'Sem data';
      if (!porData.has(data)) {
        porData.set(data, []);
      }
      porData.get(data)!.push(viagem);
    }

    const diasParaPdf = Array.from(porData.entries())
      .map(([data, viagensDia]) => ({
        data,
        viagens: viagensDia,
        distanciaTotalKm:
          Math.round(
            viagensDia.reduce((acc, viagem) => acc + viagem.distanciaKm, 0) *
              100,
          ) / 100,
      }))
      .sort((a, b) => a.data.localeCompare(b.data));

    const distanciaTotalKm =
      Math.round(
        viagens.reduce((acc, viagem) => acc + viagem.distanciaKm, 0) * 100,
      ) / 100;
    const velocidadeMaxima = viagens.reduce(
      (max, viagem) => Math.max(max, viagem.velocidadeMaxima),
      0,
    );

    const dadosPdf: HistoricoM7PdfDataDto = {
      veiculo: { codigo, placa, chassi: chassiM7 },
      periodo: { dataInicial, dataFinal },
      resumo: {
        diasComDados: diasParaPdf.length,
        totalViagens: viagens.length,
        distanciaTotalKm,
        velocidadeMaxima,
      },
      dias: diasParaPdf,
    };

    return this.pdfService.gerarPdf(dadosPdf);
  }

  async gerarPdfContestacao(
    cnpj: string,
    chassi: string,
    dataInicial: string,
    dataFinal: string,
    baseOrigin: BaseOrigin,
  ): Promise<Buffer> {
    validarPeriodoMaximoContestacao(dataInicial, dataFinal);

    const veiculoData = await this.consultarVeiculo(cnpj, chassi, baseOrigin);

    if (!veiculoData?.veiculo?.codigo) {
      throw new NotFoundException('Veículo não encontrado na plataforma M7');
    }

    const { codigo, placa, chassi: chassiM7 } = veiculoData.veiculo;

    const historicoRaw = await this.buscarHistoricoGps(
      codigo,
      dataInicial,
      dataFinal,
      baseOrigin,
    );

    const pontosRaw = Array.isArray(historicoRaw?.historico)
      ? historicoRaw.historico
      : [];

    const pontos = await this.reverseGeocodeService.montarPontosContestacao(
      pontosRaw,
      baseOrigin,
    );

    const dadosPdf: HistoricoM7ContestacaoPdfDataDto = {
      veiculo: { codigo, placa, chassi: chassiM7 },
      periodo: { dataInicial, dataFinal },
      pontos,
    };

    return this.pdfService.gerarPdfContestacao(dadosPdf);
  }

  // ---------------------------------------------------------------------------
  // Contestação V2 — streaming em duas fases
  //
  // 1) `prepararContestacaoV2`: tudo que pode falhar com status HTTP próprio
  //    (validação, M7) e a preparação dos pontos (amostragem, herança, Redis).
  //    Nenhum byte foi enviado ainda; exceções seguem para o filtro global (AllExceptionsFilter).
  // 2) `escreverContestacaoV2`: o controller já enviou os headers; o PDF é
  //    escrito em chunks (geocode do chunk → linhas → bytes no socket), o que
  //    mantém a conexão do app ativa (read timeout de 60 s entre bytes).
  // ---------------------------------------------------------------------------

  async prepararContestacaoV2(
    cnpj: string,
    chassi: string,
    dataInicial: string,
    dataFinal: string,
    baseOrigin: BaseOrigin,
  ): Promise<ContestacaoV2Preparada> {
    const inicioMs = Date.now();
    validarPeriodoMaximoContestacao(dataInicial, dataFinal);

    let t = Date.now();
    const veiculoData = await this.consultarVeiculo(cnpj, chassi, baseOrigin);
    const msM7Veiculo = Date.now() - t;

    if (!veiculoData?.veiculo?.codigo) {
      throw new NotFoundException('Veículo não encontrado na plataforma M7');
    }

    const { codigo, placa, chassi: chassiM7 } = veiculoData.veiculo;

    t = Date.now();
    const historicoRaw = await this.buscarHistoricoGps(
      codigo,
      dataInicial,
      dataFinal,
      baseOrigin,
    );
    const msM7Historico = Date.now() - t;

    const pontosRaw = Array.isArray(historicoRaw?.historico)
      ? historicoRaw.historico
      : [];

    const intervaloMinSeg = M7_GEOCODE_CONFIG.intervaloMinSeg;
    const pontosAmostrados = amostrarPontosPorIntervalo(
      pontosRaw,
      intervaloMinSeg,
    );

    t = Date.now();
    const contexto = this.reverseGeocodeService.criarContexto(baseOrigin);
    const preparo = this.reverseGeocodeService.prepararPontosContestacao(
      pontosAmostrados,
      contexto,
    );
    await this.reverseGeocodeService.carregarCacheRedis(
      preparo.ancoras,
      contexto,
    );
    const msPreparo = Date.now() - t;

    return {
      cabecalho: {
        veiculo: { codigo, placa, chassi: chassiM7 },
        periodo: { dataInicial, dataFinal },
        totalPontos: preparo.pontos.length,
        intervaloMinSeg,
      },
      preparo,
      contexto,
      pontosRaw: pontosRaw.length,
      inicioMs,
      tempos: { msM7Veiculo, msM7Historico, msPreparo },
    };
  }

  /**
   * Escreve o PDF no destino em chunks. Lança se o cliente desconectar ou se o
   * writer falhar — o controller decide como encerrar a resposta.
   */
  async escreverContestacaoV2(
    preparada: ContestacaoV2Preparada,
    destino: Writable,
  ): Promise<void> {
    const { cabecalho, preparo, contexto, inicioMs, tempos } = preparada;
    const baseOrigin = contexto.baseOrigin;
    const chunk = M7_GEOCODE_CONFIG.chunkPontos;

    const writer = this.contestacaoPdfKitService.criarWriter(
      cabecalho,
      destino,
    );
    const msPrimeiroByte = Date.now() - inicioMs;

    let msGeocode = 0;
    let msPdf = 0;

    try {
      for (let i = 0; i < preparo.pontos.length; i += chunk) {
        if (destino.destroyed || destino.writableEnded) {
          throw new Error('cliente encerrou a conexão durante o streaming');
        }

        const fatia = preparo.pontos.slice(i, i + chunk);

        const itens: ReverseGeocodeItem[] = [];
        const vistos = new Set<string>();
        for (const ponto of fatia) {
          if (!ponto.key || vistos.has(ponto.key)) continue;
          if (contexto.resolvidos.has(ponto.key)) continue;
          vistos.add(ponto.key);
          const ancora = preparo.ancoraPorKey.get(ponto.key);
          if (ancora) itens.push(ancora);
        }

        let t = Date.now();
        await this.reverseGeocodeService.resolverEnderecos(itens, contexto);
        msGeocode += Date.now() - t;

        t = Date.now();
        const linhas = this.reverseGeocodeService.montarLinhasContestacao(
          fatia,
          contexto.resolvidos,
        );
        msPdf += Date.now() - t;

        // Escreve em blocos pequenos e devolve o event loop entre eles: com
        // o geocode todo em cache nada aqui espera I/O, e dezenas de milhares
        // de linhas seguravam o processo até o PDF acabar.
        for (let j = 0; j < linhas.length; j += LINHAS_PDF_POR_BLOCO) {
          t = Date.now();
          writer.escreverLinhas(linhas.slice(j, j + LINHAS_PDF_POR_BLOCO));
          msPdf += Date.now() - t;
          await cederEventLoop();
        }
      }

      const t = Date.now();
      await writer.finalizar();
      msPdf += Date.now() - t;
    } catch (error) {
      writer.abortar();
      throw error;
    }

    this.logger.log(
      `${baseTag(baseOrigin)} [contestação V2] pontosRaw=${preparada.pontosRaw} ` +
        `pontosAmostrados=${preparo.pontos.length} intervaloMinSeg=${cabecalho.intervaloMinSeg} ` +
        `${this.reverseGeocodeService.formatarEstatisticas(contexto.estatisticas)} | ` +
        `ms: m7Veiculo=${tempos.msM7Veiculo} m7Historico=${tempos.msM7Historico} ` +
        `preparo=${tempos.msPreparo} primeiroByte=${msPrimeiroByte} geocode=${msGeocode} ` +
        `pdf=${msPdf} total=${Date.now() - inicioMs}`,
    );
  }

  async obterResumo(
    cnpj: string,
    chassi: string,
    dataInicial: string,
    dataFinal: string,
    baseOrigin: BaseOrigin,
  ): Promise<HistoricoM7ResumoResponseDto> {
    // O endpoint /monitorado/{codigo}/trajetos espera o código do MONITORADO
    // (retornado em ultima-posicao), e não o código do veículo de /veiculos/consulta.
    const veiculoData = await this.consultarVeiculoPorUltimaPosicao(
      cnpj,
      chassi,
      baseOrigin,
    );

    if (!veiculoData?.veiculo?.codigo) {
      throw new NotFoundException('Veículo não encontrado na plataforma M7');
    }

    const { codigo, placa, chassi: chassiM7 } = veiculoData.veiculo;

    const trajetosRaw = await this.buscarTrajetos(
      codigo,
      dataInicial,
      dataFinal,
      baseOrigin,
    );
    const rawList = Array.isArray(trajetosRaw?.trajetos)
      ? trajetosRaw.trajetos
      : [];

    const { viagens, dias, distanciaTotalKm, velocidadeMaxima } =
      this.viagensBuilderService.construirViagensEDias(rawList);

    return {
      veiculo: { codigo, placa, chassi: chassiM7 },
      periodo: { dataInicial, dataFinal },
      resumo: {
        diasComDados: dias.length,
        totalViagens: viagens.length,
        distanciaTotalKm,
        velocidadeMaxima,
      },
      dias,
    };
  }

  async obterRotas(
    cnpj: string,
    chassi: string,
    dataInicial: string,
    dataFinal: string,
    baseOrigin: BaseOrigin,
  ): Promise<HistoricoM7RotasResponseDto> {
    // Mesma regra de obterResumo: o código do MONITORADO (ultima-posicao)
    // é o identificador esperado pelos endpoints de histórico da M7.
    const veiculoData = await this.consultarVeiculoPorUltimaPosicao(
      cnpj,
      chassi,
      baseOrigin,
    );

    if (!veiculoData?.veiculo?.codigo) {
      throw new NotFoundException('Veículo não encontrado na plataforma M7');
    }

    const { codigo, placa, chassi: chassiM7 } = veiculoData.veiculo;

    const historicoRaw = await this.buscarHistoricoGps(
      codigo,
      dataInicial,
      dataFinal,
      baseOrigin,
    );
    const pontosRaw = Array.isArray(historicoRaw?.historico)
      ? historicoRaw.historico
      : [];
    // Em blocos: o período pode trazer dezenas de milhares de pontos.
    const pontos = await sanitizarPontosGpsEmBlocos(pontosRaw);

    return {
      veiculo: { codigo, placa, chassi: chassiM7 },
      periodo: { dataInicial, dataFinal },
      totalPontos: pontos.length,
      pontos,
    };
  }
}
