import { Module } from '@nestjs/common';
import { DatabaseModule } from './database/database.module';
import { InfraModule } from './infra/infra.module';
import { SharedModule } from './shared/shared.module';
import { QueueModule } from './queue/queue.module';
import { RedisModule } from './infra/redis/redis.module';
import { RateLimitModule } from './infra/rate-limit/rate-limit.module';
import { CacheModule } from './infra/cache/cache.module';
import { PdfModule } from './infra/pdf/pdf.module';
import { ConsistenciaModule } from './infra/outbox/outbox.module';
import { RastreamentoModule } from './rastreamento/rastreamento.module';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AuthModule } from './auth/auth.module';
import { PostosModule } from './postos/postos.module';
import { CartaoModule } from './cartao/cartao.module';
import { SgaModule } from './sga/sga.module';
import { BoletoModule } from './sga/boleto/boleto.module';
import { BeneficiosVeiculoModule } from 'src/sga/beneficios-veiculo/beneficios-veiculo.module';
import { EconomiaModule } from './economia/economia.module';
import { OficinaModule } from './oficina/oficina.module';
import { DocumentosModule } from './documentos/documentos.module';
import { AssociadoModule } from './associado/associado.module';
import { NotificationsModule } from './notifications/notifications.module';
import { AlloyalApiModule } from './beneficios/alloyal-api.module';
import { ReinspectionModule } from './reinspection/reinspection.module';
import { SliderModule } from './slider/slider.module';
import { AdminPanelModule } from './admin-panel/admin-panel.module';
import { FuelSessionModule } from './fuel-session/fuel-session.module';
import { AnalyticsModule } from './analytics/analytics.module';
import { AppVersionModule } from './app-version/app-version.module';
import { BoletoNotificacaoModule } from './boleto-notificacao/boleto-notificacao.module';
import { ExpoUpdatesModule } from './expo-updates/expo-updates.module';
import { DirectPartnersModule } from './direct-partners/direct-partners.module';
import { AssociadoSorteModule } from './associado-sorte/associado-sorte.module';
import { IndicacaoModule } from './indicacao/indicacao.module';

@Module({
  imports: [
    // Módulos globais de infraestrutura
    DatabaseModule,
    InfraModule,
    SharedModule,
    RedisModule,
    CacheModule,
    RateLimitModule,
    QueueModule,
    PdfModule,
    ConsistenciaModule,
    // Módulos de domínio
    AuthModule,
    AssociadoModule,
    SgaModule,
    BoletoModule,
    BeneficiosVeiculoModule,
    RastreamentoModule,
    PostosModule,
    CartaoModule,
    EconomiaModule,
    FuelSessionModule,
    OficinaModule,
    DocumentosModule,
    NotificationsModule,
    AlloyalApiModule,
    ReinspectionModule,
    SliderModule,
    AdminPanelModule,
    AnalyticsModule,
    AppVersionModule,
    BoletoNotificacaoModule,
    ExpoUpdatesModule,
    DirectPartnersModule,
    AssociadoSorteModule,
    IndicacaoModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
