# Alerta de ignição da Lógica (webhook)

Push de **ignição ligada** e **ignição desligada** para veículos rastreados pela Lógica Soluções.
É um fluxo à parte do webhook da M7, que não foi alterado.

```
Lógica ──POST /api/rastreamento/webhook-logica──▶ fila webhook-logica ──▶ ProcessarWebhookLogicaService
                                                                              │
                              VehicleWebhookEvent (provider = 'LOGICA') ◀─────┤
                                                                              └──▶ fila notifications ──▶ push
```

## Como a Lógica chama

Na plataforma da Lógica, cada base tem alertas personalizados (Rastreador > Alerta) com **URL do
Webhook**, **Autenticação** e **Dados extras**. Um veículo só gera evento depois que a telemetria dele é
vinculada (`addTelemetria`, tipo 1 = ignição ligada, tipo 4 = ignição desligada) — é o que a rota
`ignicao-logica` faz quando o associado liga o alerta no app.

| Alerta | Dados extras (`generalInstructions`) |
|---|---|
| IGNIÇÃO LIGADA | `IGNICAO_LIGADA\|<BASE>` |
| IGNIÇÃO DESLIGADA | `IGNICAO_DESLIGADA\|<BASE>` |

O tipo do evento vem do primeiro trecho dos dados extras, conferido com o texto de `event`
(`PLACA:IGNIÇÃO LIGADA`). Se os dois divergem, o evento é gravado como `LOGICA:NAO_RECONHECIDO` e não
gera push. O trecho da base é só informativo: quem recebe o push é decidido pelo veículo.

O payload traz `veiculoId`, `vehiclePlate` e dados do cliente (nome, CPF, telefone). **Não traz chassi,
data do evento nem id da ocorrência.** O corpo nunca vai para o log.

## Autenticação

`LogicaWebhookGuard`: o cabeçalho `Authorization` (ou o de `LOGICA_WEBHOOK_CABECALHO`) tem de ser igual
a `LOGICA_WEBHOOK_TOKEN`, puro ou com o prefixo `Bearer`. Sem a variável, a rota responde 401 a tudo.

## Como o veículo é encontrado

1. `LogicaTelemetria` pelo `veiculoId` — a linha é gravada quando o alerta é ligado pelo app.
2. Reserva: a placa (`ABC1D23` ou `ABC-1D23`) no cadastro local, **só se levar a um único chassi ativo**.
3. Não encontrou: o evento é gravado com `chassi = 'PLACA:<placa>'`, `processed = true`, sem push.

## O que fica gravado

Na mesma `VehicleWebhookEvent` da M7, sem coluna nova:

| Coluna | Valor |
|---|---|
| `provider` | `LOGICA` |
| `chassi` | chassi local (ou `PLACA:<placa>` quando não encontrado) |
| `evento` | `LOGICA:IGNICAO_LIGADA`, `LOGICA:IGNICAO_DESLIGADA` ou `LOGICA:NAO_RECONHECIDO` |
| `tipoevento` | `null` |
| `payload` | o corpo inteiro, como objeto JSON |
| `receivedAt` | instante da chegada na rota |
| `eventoHash` | hash da entrega (veículo, tipo, instante da chegada) |
| `processed` | `true` quando o evento foi tratado; reenvio e evento fora de ordem ficam `false` |

O fluxo da M7 não enxerga essas linhas: a consulta dela compara `evento`, e o da Lógica tem prefixo.

## Reenvio e ordem

A decisão é por veículo, sob trava (`rastreamento:webhook-logica:<veiculoId>`), contra o último evento
de ignição já tratado:

- mesmo tipo em menos de 60 s → reenvio: gravado, sem push;
- chegou depois de um evento mais novo já tratado → fora de ordem: gravado, sem push;
- o resto gera push (se algum vínculo ativo do chassi está com o alerta ligado).

Nova tentativa do mesmo job reencontra a linha pelo hash e não manda outro push.

## Rotas do app

| Rota | Guard | Corpo / resposta |
|---|---|---|
| `POST /api/rastreamento/ignicao-logica` | JWT | `{ chassi, evt_ign }` → `{ notificacaoIgnicao }` |
| `GET /api/rastreamento/ignicao-logica-status?chassi=` | JWT | `{ notificacaoIgnicao }` |

- O estado é o mesmo da M7: `UserVehicle.notificacaoIgnicao` (por veículo), com auditoria em
  `VeiculoComandoLog` e a mesma trava por chassi.
- **Ligar:** grava a linha em `LogicaTelemetria`, vincula na Lógica o que ainda não está ativo (tipos 1
  e 4) e só então liga o estado local. Falha da Lógica → erro para o app, nada fica ligado.
- **Desligar:** desliga o estado local primeiro; remove da Lógica só se nenhum outro vínculo ativo do
  chassi ainda quer o alerta. Falha da Lógica aqui vira linha `FALHA` na auditoria e a resposta segue
  de sucesso.
- **Status:** ligado só com o estado local ligado **e** o tipo 1 registrado em `LogicaTelemetria`.
- Sem checagem de posse, como todo o rastreamento. As respostas não dizem qual provedor atende o
  veículo.

## Implantação

1. `.env`: `LOGICA_WEBHOOK_TOKEN` (e `LOGICA_WEBHOOK_CABECALHO`, se o cabeçalho não for `Authorization`).
2. `npx prisma migrate deploy` — só cria `LogicaTelemetria`.
3. Subir a API (`docker compose up -d --build api`).
4. Na Lógica, em cada base: URL `https://<host>/api/rastreamento/webhook-logica`, o segredo no campo
   Autenticação e os dados extras da tabela acima, nos alertas IGNIÇÃO LIGADA e IGNIÇÃO DESLIGADA.
5. Conferir: ligar o alerta de um veículo pelo app, ligar e desligar a ignição → duas linhas
   `provider = 'LOGICA'` em `VehicleWebhookEvent`, uma linha em `LogicaTelemetria`, dois pushes.

Diagnóstico: eventos sem push ficam em `VehicleWebhookEvent` (`processed`, `chassi` com `PLACA:`);
falhas de vínculo, em `VeiculoComandoLog` (`resultado = 'FALHA'`); a fila aparece em `/api/admin/filas`
como `webhook-logica` e entra no alerta `FilaCriticaParada`.

## Comportamento da API conferido (2026-12-11, usuário de teste)

- `addTelemetria` de um tipo que já está ativo responde igual ao primeiro (`sucesso: true`, mesma
  mensagem) e a `telemetriaList` continua com um item ativo por tipo. O "ligar" consulta a lista e só
  vincula o que falta; se mesmo assim repetir, não há erro.
- `removeTelemetria` responde `{ "mensagem": "Alerta removido com sucesso", "sucesso": true }`, também
  quando o tipo não estava ativo. O "desligar" consulta a lista e só remove o que está ativo.
- As respostas de `addTelemetria` e `removeTelemetria` trazem só `mensagem` e `sucesso` (sem `logado`).
- Token que não vale: `addTelemetria` e `removeTelemetria` respondem `{ "logado": false }` (HTTP 200) e a
  `telemetriaList` responde `{ "lista": [], "logado": false }`. Nos três casos é sessão vencida (renova
  e repete), nunca "nenhum tipo ativo".
- O vínculo repetido não gera duas entregas do mesmo evento (conferido pelo dono do projeto).
- Ciclo completo rodado com o código compilado nos dois veículos de teste: ligar com os tipos já ativos
  (só registra), desligar (remove 1 e 4), desligar de novo (nada a remover) e ligar (cadastra 1 e 4).

## Pendências com a Lógica

- Política de reenvio do webhook (calibra a janela de 60 s, `JANELA_DE_REENVIO_MS`).
- Veículo que já tinha a notificação de ignição ativa ANTES da personalização dos alertas: o vínculo
  antigo pode continuar apontando para o alerta padrão, sem webhook. O "ligar" não recria vínculo que a
  Lógica já mostra como ativo; nesses casos, remover e vincular de novo.
