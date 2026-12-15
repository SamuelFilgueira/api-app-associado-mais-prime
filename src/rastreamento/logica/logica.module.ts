import { Module } from '@nestjs/common';
import { TrajetosController } from 'src/rastreamento/logica/controllers/trajetos.controller';
import { LogicaRastreamentoService } from 'src/rastreamento/logica/services/rastreamento.logica';
import { LogicaAuthService } from 'src/rastreamento/logica/services/logica-auth.service';
import { TrajetosService } from 'src/rastreamento/logica/services/trajetos.service';
import { TrajetoPdfLogicaService } from 'src/rastreamento/logica/pdf/trajeto-pdf-logica.service';
import { LogicaHistoricoService } from 'src/rastreamento/logica/services/logica-historico.service';
import { ProvedorLogica } from 'src/rastreamento/logica/services/logica-provedor';
import { LogicaTelemetriaService } from 'src/rastreamento/logica/services/logica-telemetria.service';

/**
 * Provedor de rastreamento Lógica Soluções (posição, trajetos, histórico, PDF
 * e o cadastro de telemetria que alimenta o webhook de ignição).
 */
@Module({
  controllers: [TrajetosController],
  providers: [
    LogicaRastreamentoService,
    ProvedorLogica,
    LogicaAuthService,
    TrajetosService,
    TrajetoPdfLogicaService,
    LogicaHistoricoService,
    LogicaTelemetriaService,
  ],
  exports: [
    LogicaRastreamentoService,
    ProvedorLogica,
    TrajetosService,
    LogicaHistoricoService,
    LogicaTelemetriaService,
  ],
})
export class LogicaModule {}
