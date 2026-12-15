import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { TravaService } from 'src/infra/redis/trava.service';
import { LogicaTelemetriaService } from 'src/rastreamento/logica/services/logica-telemetria.service';
import { LogicaTelemetriaRepository } from 'src/rastreamento/repositories/logica-telemetria.repository';
import { VeiculoRastreamentoRepository } from 'src/rastreamento/repositories/veiculo-rastreamento.repository';
import { ComandoIgnicaoLogicaService } from 'src/rastreamento/services/comando-ignicao-logica.service';
import { ComandosVeiculoService } from 'src/rastreamento/services/comandos-veiculo.service';
import { BancoRastreamentoEmMemoria } from 'src/rastreamento/testing/banco-rastreamento.memoria';
import { TravaLivre } from 'src/rastreamento/testing/montar-rastreamento';
import { IntegrationError } from 'src/shared/erros/erros';

const CHASSI = '9BWZZZ377VT004251';
const VEICULO_ID = 700123;
const BASE = 'MAIS_PRIME';

/** Dublê do client da Lógica com o cadastro de telemetria em memória. */
function logicaFalsa() {
  const ativos = new Set<number>();
  const cliente = {
    ativos,
    veiculoPorChassi: jest.fn((chassi: string) =>
      Promise.resolve(
        chassi === CHASSI
          ? { id: VEICULO_ID, placa: 'ABC1D23', marca: 'M', modelo: 'X' }
          : null,
      ),
    ),
    tiposAtivos: jest.fn(() => Promise.resolve(new Set(ativos))),
    adicionar: jest.fn((_veiculoId: number, tipo: number) => {
      ativos.add(tipo);
      return Promise.resolve();
    }),
    remover: jest.fn((_veiculoId: number, tipo: number) => {
      ativos.delete(tipo);
      return Promise.resolve();
    }),
  };
  return cliente;
}

function montar() {
  const banco = new BancoRastreamentoEmMemoria();
  const logica = logicaFalsa();
  const trava = new TravaLivre();
  const service = new ComandoIgnicaoLogicaService(
    new VeiculoRastreamentoRepository(banco.prisma),
    new LogicaTelemetriaRepository(banco.prisma),
    logica as unknown as LogicaTelemetriaService,
    trava as unknown as TravaService,
  );
  const dono = banco.comUsuario();
  const veiculo = banco.comVeiculo({ userId: dono.id, chassi: CHASSI });
  const autor = { userId: dono.id };
  const auditoria = () =>
    banco.comandos.map((c) => [c.comando, c.valor, c.resultado]);

  return { banco, logica, trava, service, dono, veiculo, autor, auditoria };
}

describe('ComandoIgnicaoLogicaService', () => {
  describe('ligar', () => {
    it('cadastra os tipos 1 e 4 na Lógica, grava o vínculo e liga o alerta do veículo', async () => {
      const t = montar();
      t.veiculo.ancoraAtiva = true;

      const r = await t.service.ignicao(CHASSI, true, BASE, t.autor);

      expect(r).toEqual({ notificacaoIgnicao: true });
      expect(t.logica.adicionar.mock.calls).toEqual([
        [VEICULO_ID, 1, BASE],
        [VEICULO_ID, 4, BASE],
      ]);
      expect(t.banco.telemetrias).toEqual([
        expect.objectContaining({
          veiculoId: VEICULO_ID,
          chassi: CHASSI,
          placa: 'ABC1D23',
          baseOrigin: BASE,
          ignicaoLigada: true,
          ignicaoDesligada: true,
        }),
      ]);
      // A âncora do veículo não muda; a conta recebe o agregado.
      expect(t.veiculo).toMatchObject({
        notificacaoIgnicao: true,
        ancoraAtiva: true,
      });
      expect(t.banco.usuario(t.dono.id)).toMatchObject({
        notificacaoIgnicao: true,
      });
      expect(t.auditoria()).toEqual([['IGNICAO', true, 'OK']]);
      expect(t.banco.comandos[0]).toMatchObject({
        userId: t.dono.id,
        userVehicleId: t.veiculo.id,
        chassi: CHASSI,
        baseOrigin: BASE,
      });
    });

    it.each([true, 1, 'true', '1'])('aceita evt_ign = %p', async (valor) => {
      const t = montar();

      await expect(
        t.service.ignicao(CHASSI, valor, BASE, t.autor),
      ).resolves.toEqual({ notificacaoIgnicao: true });
    });

    it('telemetria que já está ativa na Lógica não é cadastrada de novo', async () => {
      const t = montar();
      t.logica.ativos.add(1);

      await t.service.ignicao(CHASSI, true, BASE, t.autor);

      expect(t.logica.adicionar.mock.calls).toEqual([[VEICULO_ID, 4, BASE]]);
      expect(t.banco.telemetrias[0]).toMatchObject({
        ignicaoLigada: true,
        ignicaoDesligada: true,
      });
    });

    it('valor herdado da conta NÃO atalha: sem cadastro na Lógica, o status é falso e ligar cadastra', async () => {
      const t = montar();
      t.dono.notificacaoIgnicao = true; // veículo ainda `null`

      await expect(t.service.status(CHASSI, t.autor)).resolves.toEqual({
        notificacaoIgnicao: false,
      });

      await t.service.ignicao(CHASSI, true, BASE, t.autor);

      expect(t.logica.adicionar).toHaveBeenCalledTimes(2);
      await expect(t.service.status(CHASSI, t.autor)).resolves.toEqual({
        notificacaoIgnicao: true,
      });
    });

    it('falha ao cadastrar o tipo 4: o erro vai ao app, o alerta NÃO fica ligado e a auditoria registra FALHA', async () => {
      const t = montar();
      const recusa = new IntegrationError({
        vendor: 'logica',
        tipo: 'recusado',
        detalhes: { mensagem: 'veículo sem equipamento' },
      });
      t.logica.adicionar.mockImplementation((_id: number, tipo: number) => {
        if (tipo === 4) return Promise.reject(recusa);
        t.logica.ativos.add(tipo);
        return Promise.resolve();
      });

      await expect(t.service.ignicao(CHASSI, true, BASE, t.autor)).rejects.toBe(
        recusa,
      );

      expect(t.veiculo.notificacaoIgnicao).toBeNull();
      expect(t.banco.usuario(t.dono.id)!.notificacaoIgnicao).toBe(false);
      expect(t.auditoria()).toEqual([['IGNICAO', true, 'FALHA']]);
      expect(t.banco.comandos[0].erro).toBe(
        'INTEGRACAO_RECUSADO: veículo sem equipamento',
      );
      // O que chegou a ser cadastrado fica registrado, para a nova tentativa.
      expect(t.banco.telemetrias[0]).toMatchObject({
        ignicaoLigada: true,
        ignicaoDesligada: false,
      });
      await expect(t.service.status(CHASSI, t.autor)).resolves.toEqual({
        notificacaoIgnicao: false,
      });

      // Nova tentativa: só o que faltou vai à Lógica.
      t.logica.adicionar.mockClear();
      t.logica.adicionar.mockImplementation((_id: number, tipo: number) => {
        t.logica.ativos.add(tipo);
        return Promise.resolve();
      });
      await t.service.ignicao(CHASSI, true, BASE, t.autor);
      expect(t.logica.adicionar.mock.calls).toEqual([[VEICULO_ID, 4, BASE]]);
      expect(t.veiculo.notificacaoIgnicao).toBe(true);
    });

    it('chassi que a Lógica não conhece: 404, nada cadastrado, auditoria FALHA', async () => {
      const t = montar();
      t.logica.veiculoPorChassi.mockResolvedValue(null);

      await expect(
        t.service.ignicao(CHASSI, true, BASE, t.autor),
      ).rejects.toMatchObject({
        code: 'RASTREAMENTO_VEICULO_NAO_ENCONTRADO',
        status: 404,
      });
      expect(t.logica.adicionar).not.toHaveBeenCalled();
      expect(t.banco.telemetrias).toHaveLength(0);
      expect(t.veiculo.notificacaoIgnicao).toBeNull();
      expect(t.auditoria()).toEqual([['IGNICAO', true, 'FALHA']]);
    });

    it('chassi sem vínculo local: 404 sem chamar a Lógica', async () => {
      const t = montar();

      await expect(
        t.service.ignicao('CHASSISEMVINCULO01', true, BASE, t.autor),
      ).rejects.toMatchObject({
        code: 'RASTREAMENTO_VEICULO_NAO_ENCONTRADO',
        status: 404,
      });
      expect(t.logica.veiculoPorChassi).not.toHaveBeenCalled();
    });
  });

  describe('desligar', () => {
    async function ligado() {
      const t = montar();
      await t.service.ignicao(CHASSI, true, BASE, t.autor);
      t.banco.comandos = [];
      return t;
    }

    it('desliga o alerta do veículo e remove os tipos 1 e 4 da Lógica', async () => {
      const t = await ligado();

      const r = await t.service.ignicao(CHASSI, false, BASE, t.autor);

      expect(r).toEqual({ notificacaoIgnicao: false });
      expect(t.veiculo.notificacaoIgnicao).toBe(false);
      expect(t.banco.usuario(t.dono.id)!.notificacaoIgnicao).toBe(false);
      expect(t.logica.remover.mock.calls).toEqual([
        [VEICULO_ID, 1, BASE],
        [VEICULO_ID, 4, BASE],
      ]);
      expect(t.banco.telemetrias[0]).toMatchObject({
        ignicaoLigada: false,
        ignicaoDesligada: false,
      });
      expect(t.auditoria()).toEqual([['IGNICAO', false, 'OK']]);
    });

    it('o estado local é gravado ANTES de falar com a Lógica', async () => {
      const t = await ligado();
      let estadoNaHoraDaChamada: boolean | null = null;
      t.logica.tiposAtivos.mockImplementation(() => {
        estadoNaHoraDaChamada = t.veiculo.notificacaoIgnicao;
        return Promise.resolve(new Set(t.logica.ativos));
      });

      await t.service.ignicao(CHASSI, false, BASE, t.autor);

      expect(estadoNaHoraDaChamada).toBe(false);
    });

    it('a Lógica falha na remoção: o alerta fica desligado, a resposta é de sucesso e a falha vai para a auditoria', async () => {
      const t = await ligado();
      t.logica.remover.mockRejectedValue(
        new IntegrationError({ vendor: 'logica', tipo: 'timeout' }),
      );

      await expect(
        t.service.ignicao(CHASSI, false, BASE, t.autor),
      ).resolves.toEqual({ notificacaoIgnicao: false });

      expect(t.veiculo.notificacaoIgnicao).toBe(false);
      expect(t.auditoria()).toEqual([
        ['IGNICAO', false, 'OK'],
        ['IGNICAO', false, 'FALHA'],
      ]);
      expect(t.banco.comandos[1].erro).toBe('INTEGRACAO_TIMEOUT');
      // O cadastro continua marcado: o próximo desligar tenta remover de novo.
      expect(t.banco.telemetrias[0]).toMatchObject({
        ignicaoLigada: true,
        ignicaoDesligada: true,
      });
    });

    it('outro usuário do mesmo veículo ainda quer o alerta: o cadastro na Lógica fica', async () => {
      const t = await ligado();
      const outro = t.banco.comUsuario();
      t.banco.comVeiculo({
        userId: outro.id,
        chassi: CHASSI,
        notificacaoIgnicao: true,
      });

      await t.service.ignicao(CHASSI, false, BASE, t.autor);

      expect(t.veiculo.notificacaoIgnicao).toBe(false);
      expect(t.logica.remover).not.toHaveBeenCalled();
      expect(t.banco.telemetrias[0]).toMatchObject({ ignicaoLigada: true });

      // Quando o último desliga, aí sim a Lógica é limpa.
      await t.service.ignicao(CHASSI, false, BASE, { userId: outro.id });
      expect(t.logica.remover).toHaveBeenCalledTimes(2);
    });

    it('veículo sem cadastro na Lógica: só desliga o estado local', async () => {
      const t = montar();
      t.veiculo.notificacaoIgnicao = true;

      await expect(
        t.service.ignicao(CHASSI, false, BASE, t.autor),
      ).resolves.toEqual({ notificacaoIgnicao: false });
      expect(t.veiculo.notificacaoIgnicao).toBe(false);
      expect(t.logica.tiposAtivos).not.toHaveBeenCalled();
      expect(t.logica.remover).not.toHaveBeenCalled();
    });
  });

  describe('status', () => {
    it('ligado só com estado local ligado E tipo 1 cadastrado', async () => {
      const t = montar();
      await t.service.ignicao(CHASSI, true, BASE, t.autor);

      await expect(t.service.status(CHASSI, t.autor)).resolves.toEqual({
        notificacaoIgnicao: true,
      });

      t.banco.telemetrias[0].ignicaoLigada = false;
      await expect(t.service.status(CHASSI, t.autor)).resolves.toEqual({
        notificacaoIgnicao: false,
      });
    });

    it('chassi sem vínculo local, veículo inativo ou dono inativo: desligado', async () => {
      const t = montar();
      await t.service.ignicao(CHASSI, true, BASE, t.autor);

      await expect(
        t.service.status('CHASSISEMVINCULO01', t.autor),
      ).resolves.toEqual({ notificacaoIgnicao: false });

      t.veiculo.isActive = false;
      await expect(t.service.status(CHASSI, t.autor)).resolves.toEqual({
        notificacaoIgnicao: false,
      });
    });

    it('a resposta não diz qual provedor atende o veículo', async () => {
      const t = montar();
      await t.service.ignicao(CHASSI, true, BASE, t.autor);

      expect(Object.keys(await t.service.status(CHASSI, t.autor))).toEqual([
        'notificacaoIgnicao',
      ]);
    });

    it('chassi vazio: 400', async () => {
      const t = montar();

      await expect(t.service.status('  ', t.autor)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });
  });

  describe('regras comuns', () => {
    it('usa a MESMA trava por chassi dos comandos da M7', async () => {
      const t = montar();
      const m7 = {
        ignicaoM7: jest.fn().mockResolvedValue({ mensagem: 'ok' }),
      };
      const travaDaM7 = new TravaLivre();
      const comandosDaM7 = new ComandosVeiculoService(
        new VeiculoRastreamentoRepository(t.banco.prisma),
        m7 as never,
        travaDaM7 as unknown as TravaService,
      );

      await t.service
        .ignicao(` ${CHASSI.toLowerCase()} `, true, BASE, {
          userId: null,
        })
        .catch(() => undefined);
      await comandosDaM7.ignicao('1', CHASSI, true, BASE, t.autor);

      expect(t.trava.chaves).toEqual([`rastreamento:comando:${CHASSI}`]);
      expect(travaDaM7.chaves).toEqual(t.trava.chaves);
    });

    it('sem checagem de posse: outro associado liga o alerta do veículo', async () => {
      const t = montar();
      const curioso = t.banco.comUsuario();

      await expect(
        t.service.ignicao(CHASSI, true, BASE, { userId: curioso.id }),
      ).resolves.toEqual({ notificacaoIgnicao: true });

      expect(t.veiculo.notificacaoIgnicao).toBe(true);
      // A auditoria registra QUEM comandou.
      expect(t.banco.comandos[0]).toMatchObject({
        userId: curioso.id,
        userVehicleId: t.veiculo.id,
        resultado: 'OK',
      });
    });

    it('token do painel: vai para a auditoria como usuário do painel', async () => {
      const t = montar();

      await t.service.ignicao(CHASSI, true, BASE, {
        userId: null,
        painelUserId: 77,
      });

      expect(t.banco.comandos[0]).toMatchObject({
        userId: null,
        adminPanelUserId: 77,
        resultado: 'OK',
      });
    });

    it('rastreamento cortado pelo painel: 403 sem chamar a Lógica', async () => {
      const t = montar();
      t.veiculo.cortarRastreamento = true;

      await expect(
        t.service.ignicao(CHASSI, true, BASE, t.autor),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(t.logica.veiculoPorChassi).not.toHaveBeenCalled();
    });

    it.each([undefined, null, 'talvez', 2, {}])(
      'evt_ign inválido (%p): 400',
      async (valor) => {
        const t = montar();

        await expect(
          t.service.ignicao(CHASSI, valor, BASE, t.autor),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(t.logica.veiculoPorChassi).not.toHaveBeenCalled();
      },
    );

    it('chassi vazio: 400', async () => {
      const t = montar();

      await expect(
        t.service.ignicao('', true, BASE, t.autor),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
