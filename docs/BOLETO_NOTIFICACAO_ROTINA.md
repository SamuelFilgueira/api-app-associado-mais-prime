# Régua de Notificações Push de Boletos (SGA) — v2

> **Atualizado:** 2026-09-10 · **Fonte da regra:** documento do gestor "Régua de notificações push — vencimento do boleto mensal", versão 10/09/2026 · **Módulo:** `src/boleto-notificacao/`

Rotina agendada que roda **todo dia às 11:00** (America/Sao_Paulo, configurável) e dispara push (Expo) nas seis etapas da régua de cobrança, consultando os boletos **ABERTOS** no SGA por **vencimento efetivo**.

## 1. Regras implementadas

### Âncora: vencimento efetivo (D)

A régua define D = vencimento efetivo (se a data original cai em sábado/domingo/feriado, D = próximo dia útil, incluindo feriados locais do associado). A implementação usa o **`data_vencimento` do SGA**, que já vem prorrogado pelo próprio sistema de cobrança — assim os calendários de feriado (inclusive estaduais/municipais) ficam a cargo do SGA/banco, sem calendário próprio no backend. O `data_vencimento_original` não é mais usado como âncora.

Consequência: **não existe mais "dia fixo de gatilho"** — toda etapa é consultada todos os dias, porque D pode cair em qualquer dia útil.

### Etapas (enum `BoletoNotificacaoTipo`)

| Etapa | Janela consultada (data_vencimento) | Condição | Título |
|---|---|---|---|
| `DM5` (D-5) | hoje+1 até hoje+5 | boleto gerado e ABERTO | Seu boleto de {mes} já está no app |
| `D0` | hoje | ABERTO | Seu boleto vence hoje |
| `D1` (D+1) | hoje−1 | ABERTO | Lembrete rápido sobre seu boleto |
| `D5` (D+5) | hoje−5 | ABERTO | Hoje é o último dia para manter sua proteção |
| `D6` (D+6) | hoje−6 | ABERTO + contrato suspenso* | Seu veículo está sem proteção |
| `D20` (D+20) | hoje−20 | ABERTO + contrato suspenso*; encerra a régua | Último dia para reativar sem nova vistoria |

- **Mais recente por placa**: havendo mais de um boleto EM ABERTO do mesmo tipo para a mesma placa, apenas o de `data_vencimento` mais recente participa da régua (os antigos são ignorados por completo, inclusive no catch-up). Para viabilizar essa regra, a rotina faz **uma única consulta ampla ao SGA por tenant/dia** (janela D-5 futuro até D+20+alcance no passado) e roteia as etapas em memória — falha nessa consulta marca todas as etapas do tenant como FALHA.
- **Regra global de faixas (catch-up)**: as etapas pós-vencimento cobrem FAIXAS de atraso, não só o dia exato — D+1: 1–4, D+5: 5, D+6: 6–19, D+20: 20 a 20+ (default 40). Um boleto ABERTO que entra atrasado na régua recebe a mensagem da faixa atual (uma única vez, via idempotência) e depois escala normalmente; boletos acompanhados desde o início continuam recebendo cada etapa no dia exato.
- **DM5 em janela**: consultar hoje+1..hoje+5 todos os dias implementa "se o boleto for gerado depois de D-5, disparar quando aparecer (até D-1); se gerado em D ou depois, pular" — a idempotência garante um único envio por associado × vencimento.
- **Pagamento cancela a régua**: cada etapa consulta `codigo_situacao_boleto = 2` (ABERTO) na hora do envio; boleto BAIXADO/CANCELADO/EXCLUÍDO sai automaticamente. Limitação conhecida: "aguardando compensação" não é um status distinto no SGA — enquanto a baixa não é registrada, o boleto ainda conta como ABERTO.
- ***Contrato suspenso** (D6/D20): filtro opcional por `situacao_veiculo` dos veículos do boleto, via `BOLETO_NOTIFICACAO_SITUACOES_SUSPENSO` (ex.: `INADIMPLENTE,INADIMPLENTE +90`). Vazio = sem filtro extra (default) — **validar com o gestor quais situações do SGA caracterizam "suspenso"**.
- **Tipo de boleto**: `BOLETO_NOTIFICACAO_CODIGOS_TIPO_BOLETO` (ex.: `1,5` = MENSALIDADE, FECHAMENTO) restringe a régua ao boleto mensal; vazio = todos (default) — **decidir com o gestor** (avulsos/quitações entram?).

### Mensagens e tokens

Textos default = textos oficiais do PDF (em `DEFAULT_MENSAGENS`, `config/boleto-notificacao.config.ts`); sobrescreva por env `BOLETO_NOTIFICACAO_MSG_<ETAPA>_{TITULO,CORPO}`. Tokens disponíveis em título e corpo:

| Token | Valor | Exemplo |
|---|---|---|
| `{nome}` | primeiro nome do associado (SGA), capitalizado | Kaio |
| `{placa}` | placa do 1º veículo do boleto (fallback "seu veículo") | ABC1D23 |
| `{mes}` | competência por extenso, de `mes_referente` | Setembro |
| `{data}` | D em DD/MM | 10/09 |
| `{vencimento}` | D em dd/mm/yyyy (legado) | 10/09/2026 |
| `{quantidade}` | nº de boletos do associado nesse vencimento | 2 |

### Demais regras (inalteradas da v1)

1 push por **associado × vencimento** (N boletos agregados; `quantidadeBoletos` no log); casamento por CPF/CNPJ normalizado com `user.cpf` (ativo, tenant compatível, token válido); idempotência pela unique `(tenant, codigoAssociado, dataVencimentoOriginal*, tipoMensagem)`; envio em lotes de 100; deep-link `internal_route → financeiro`; histórico no sino do app; receipts após ~15 min com invalidação de token `DeviceNotRegistered`; métricas por execução (coberturas de elegíveis e entrega). Falha em uma etapa não interrompe as demais.

\* A coluna `dataVencimentoOriginal` (banco) passou a armazenar o **vencimento efetivo** — o nome foi mantido para evitar migration destrutiva.

## 2. Configuração (env — todas com default)

| Env | Default | Descrição |
|---|---|---|
| `BOLETO_NOTIFICACAO_ENABLED` | `false` | Liga o cron diário; execução manual funciona sempre |
| `BOLETO_NOTIFICACAO_HORARIO` | `11:00` | HH:mm America/Sao_Paulo |
| `BOLETO_NOTIFICACAO_REGUA_DIAS` | vazio (régua padrão) | Troca as seis etapas por uma lista de dias, ex.: `-10,-5,-3,0,5`. Ver "Régua por dias" no fim deste documento |
| `BOLETO_NOTIFICACAO_OFFSET_{DM5,D1,D5,D6,D20}` | `5,1,5,6,20` | Dias corridos (DM5 = tamanho da janela pré-vencimento) |
| `BOLETO_NOTIFICACAO_MSG_<ETAPA>_{TITULO,CORPO}` | textos da régua | `<ETAPA>` ∈ DM5, D0, D1, D5, D6, D20 |
| `BOLETO_NOTIFICACAO_CODIGOS_TIPO_BOLETO` | vazio (todos) | ex.: `1,5` |
| `BOLETO_NOTIFICACAO_SITUACOES_SUSPENSO` | vazio (sem filtro) | ex.: `INADIMPLENTE,INADIMPLENTE +90` |
| `BOLETO_NOTIFICACAO_QTD_POR_PAGINA` / `_RECEIPTS_DELAY_MIN` / `_TENANTS` / `_SGA_MOCK_FILE` | `500` / `15` / todas / — | como na v1 |
| `BOLETO_NOTIFICACAO_PAUSA_ENTRE_PAGINAS_MS` | `60000` | pausa entre páginas consecutivas da consulta ao SGA. A Hinova bloqueia temporariamente o token por "extração de dados" quando as páginas chegam em rajada; 1 página/min descaracteriza o padrão. `0` desliga. Não há pausa antes da primeira página nem no mock. Com 13 páginas a varredura leva ~12 min. |

Config lida no boot — alterou env, reinicie a API. Removidas da v1: `DIAS_VENCIMENTO` e `FALLBACK_MES_CURTO` (dias fixos não existem mais; fevereiro é resolvido pelo próprio vencimento efetivo).

**Bloqueio de token durante a varredura (desde 2026-10-06):** a consulta paginada chama o SGA com `failoverTokenBase: false`. Se a Hinova bloquear o token de base ativo no meio das páginas, a rotina **não** alterna para o token reserva (continuar a extração com ele só o bloquearia também, e é ele que mantém o app funcionando). A execução falha, fica registrada como `FALHA` e o job é repetido em +10 e +20 min (`attempts: 3`, backoff exponencial de 10 min), varrendo de novo só as bases que falharam; o próximo agendamento diário roda normalmente. Detalhes em `docs/HINOVA_BLOQUEIO_TOKEN_PROTECOES.md`.

## 3. Endpoints admin e migration

Endpoints inalterados (`/api/boleto-notificacao/admin/*`, role ADMIN). Mudanças de payload: `GET /config` não traz mais `diasVencimento`/`fallbackMesCurto`/`diasEfetivos*` e `offsets`/`mensagens` agora têm as 6 etapas; `simular-datas` retorna a **janela** por etapa (DM5 = intervalo) com `gatilho` sempre `true`; `POST /executar` aceita `tipos` ∈ {DM5, D0, D1, D5, D6, D20}; dry-run agora inclui `titulo`/`corpo`/`vencimento` renderizados na `amostraDestinatarios`.

Migration: `20260910120000_regua_boleto_notificacao_v2` (amplia o enum `tipoMensagem`). Produção: `npx prisma migrate deploy`.

**Painel (protecto-admin-suite)** — ajustes necessários: `BOLETO_NOTIFICACao_TIPOS`/labels com as 6 etapas em `types/boletoNotificacao.ts` e `pages/BoletoNotificacao.tsx`; na aba "Agendamento e regras", remover `diasVencimento`/`diasEfetivosFevereiro`/`fallbackMesCurto` (não existem mais na resposta — hoje quebrariam a tela) e exibir os novos offsets/mensagens.

## 4. Teste local / homologação

1. Dry-run com mock: `BOLETO_NOTIFICACAO_SGA_MOCK_FILE=test/fixtures/sga-boleto-kaio.mock.json` (boleto MENSALIDADE ABERTO, venc. efetivo 10/09/2026, CPF de teste) → painel/`POST /executar` com `{"dataReferencia":"10/09/2026","tipos":["D0"],"dryRun":true,"sync":true}` — a amostra mostra o título/corpo renderizados.
2. Envio real com mock (push no celular): mesmo comando sem `dryRun`.
3. Homologação contra o SGA real: dry-run sem mock num dia com vencimentos e conferir volume/paginação (`quantidade_por_pagina`, aviso de duplicados) e os contadores `semUsuario`/`semToken`.
4. `npx jest src/boleto-notificacao` — 23 testes cobrem janelas, textos oficiais, tokens, filtros de tipo/suspenso, idempotência e receipts.

## 5. Pendências a validar com gestor/Hinova

1. Quais `situacao_veiculo` caracterizam **contrato suspenso** (D6/D20) — hoje sem filtro extra por default.
2. Quais `codigo_tipo_boleto` entram na régua (só mensalidade/fechamento?) — hoje todos.
3. "Aguardando compensação" não existe como status no SGA — a régua só para quando a baixa é registrada.
4. Critério de parada da paginação com >500 registros ainda não validado empiricamente no SGA real.
5. Rate limit da Hinova (throttle não implementado).

## Atualização (novembro de 2026)

- **Uma execução por base e dia.** Trava no Redis por base e data de referência. Na rota manual
  síncrona, base ocupada vem com `status: PULADA` e `motivoDoPulo: EXECUCAO_EM_CURSO`; se nenhuma base
  pedida pôde rodar, a rota responde 409 `REGUA_EM_EXECUCAO`.
- **Quem ficou no meio do caminho é reenviado.** Log `ENFILEIRADO` sem ticket há 5 minutos ou mais, e
  `FALHA` de transporte (`expoErro` começando por `SEND_ERROR:`), voltam a ser elegíveis enquanto o
  boleto estiver na faixa da etapa. `ENVIADO`, `ENTREGUE` e recusa do Expo são definitivos.
  **Antes do primeiro deploy**, confira quantas linhas antigas se enquadram (a consulta está em
  `docs/OPERACAO_E_DEPLOY.md`): elas serão reenviadas na primeira execução.
- **Envio por lote**: reserva, envia e grava o desfecho de 100 em 100. Uma queda no meio deixa no
  máximo um lote sem desfecho.
- **O job falha quando uma base falha** (ou termina com pendentes) e é repetido; antes concluía com
  sucesso e a falha só aparecia no retorno. As bases já concluídas não são varridas de novo no retry.
- A resposta do `executar` síncrono ganhou `totalReenvios` e `totalPendentes`.
- Métrica `boleto_regua_ultima_execucao_timestamp_seconds` por base; o alerta dispara se passar de
  26 h sem conclusão.

## Régua por dias (dezembro de 2026)

A régua descrita acima é a **padrão** e continua valendo, sem nenhuma mudança, em todo deploy que não
define `BOLETO_NOTIFICACAO_REGUA_DIAS`. Com a variável definida, o deploy passa a usar a **régua por
dias**: quem configura escolhe em quais dias, em relação ao vencimento, o push sai.

```env
# 10, 5 e 3 dias antes, no dia e 5 dias depois
BOLETO_NOTIFICACAO_REGUA_DIAS=-10,-5,-3,0,5
```

- **Formato**: inteiros de `-60` a `60` separados por vírgula. Negativo = dias antes do vencimento,
  `0` = no dia, positivo = dias depois. A ordem não importa; dia repetido ou valor fora do formato
  derruba o boot com a mensagem dizendo o que está errado.
- **Para tirar um dia, apague-o da lista; para acrescentar, inclua-o** (e os dois textos dele). Vale no
  próximo restart.
- **Nome da etapa**: cada dia vira uma etapa — `DM<n>` para n dias antes, `D0` para o dia, `D<n>` para n
  dias depois. `-10,-5,-3,0,5` → `DM10`, `DM5`, `DM3`, `D0`, `D5`. É esse nome que aparece no log, no
  painel, em `tipos` do `POST /executar` e nas variáveis de texto.
- **Textos**: `BOLETO_NOTIFICACAO_MSG_<ETAPA>_TITULO` e `_CORPO` são **obrigatórios para toda etapa**
  (mesmos tokens da régua padrão). Não há texto padrão: os da régua padrão falam de perda de proteção,
  de nova vistoria e citam a marca de quem a definiu. Etapa sem título ou corpo derruba o boot, com os
  nomes das variáveis que faltam.
- **Dia exato**: a etapa vale só para o boleto que vence (ou venceu) exatamente naquele número de dias.
  Não há faixa de atraso nem janela: ligar a régua, ou acrescentar um dia, não dispara nada para quem já
  passou do dia. A contrapartida é que, se a rotina não rodar num dia (as três tentativas do job
  falharem), as etapas daquele dia não são repostas — o mesmo que já acontece com a D0 e a D+5 da régua
  padrão.
- **O que não se aplica**: `BOLETO_NOTIFICACAO_OFFSET_*`, `BOLETO_NOTIFICACAO_D20_ALCANCE` e
  `BOLETO_NOTIFICACAO_SITUACOES_SUSPENSO` são da régua padrão. Se estiverem definidas, são ignoradas e o
  boot avisa no log quais são. `DM5`, `D5`, `D6` e `D20`, aqui, são dias comuns.
- **O que continua igual**: boleto ABERTO, `BOLETO_NOTIFICACAO_CODIGOS_TIPO_BOLETO`, "mais recente por
  placa", um push por associado × vencimento × etapa, reenvio de quem ficou no meio do caminho, recibos,
  trava por base e dia, horário e agendamento.

### Consulta ao SGA (bloqueio de token)

Nada muda na forma de consultar a Hinova: **uma consulta por base e dia** alimenta todas as etapas, com
a pausa entre páginas (`BOLETO_NOTIFICACAO_PAUSA_ENTRE_PAGINAS_MS`) e sem alternar para o token reserva.
Acrescentar dias não acrescenta consultas. O período consultado vai do dia mais atrasado ao mais
adiantado da lista — `-10,-5,-3,0,5` consulta de hoje−5 a hoje+10, 16 dias, contra os 66 da régua
padrão (hoje−60 a hoje+5).

Uma etapa pedida que não existe na régua do deploy (rota manual, ou job enfileirado antes de uma troca
de configuração) é recusada **antes** da consulta: 400 na rota, e no job um erro definitivo
(`ETAPA_FORA_DA_REGUA`), que a fila não repete.

### Exemplo completo

```env
BOLETO_NOTIFICACAO_ENABLED=true
BOLETO_NOTIFICACAO_HORARIO=11:00
BOLETO_NOTIFICACAO_REGUA_DIAS=-10,-5,-3,0,5
BOLETO_NOTIFICACAO_MSG_DM10_TITULO=Seu boleto de {mes} já está no app
BOLETO_NOTIFICACAO_MSG_DM10_CORPO=Oi, {nome}! O boleto da sua proteção já está disponível e vence em {data}. Quando quiser, é só abrir o app e pagar.
BOLETO_NOTIFICACAO_MSG_DM5_TITULO=...
BOLETO_NOTIFICACAO_MSG_DM5_CORPO=...
BOLETO_NOTIFICACAO_MSG_DM3_TITULO=...
BOLETO_NOTIFICACAO_MSG_DM3_CORPO=...
BOLETO_NOTIFICACAO_MSG_D0_TITULO=...
BOLETO_NOTIFICACAO_MSG_D0_CORPO=...
BOLETO_NOTIFICACAO_MSG_D5_TITULO=...
BOLETO_NOTIFICACAO_MSG_D5_CORPO=...
```

Cada texto fica em uma linha, sem aspas e sem `#`.

### Conferir depois de configurar

1. Log do boot: `[BOLETO-NOTIF] Config: enabled=true ... regua=POR_DIAS dias=[-10,-5,-3,0,5] etapas=[DM10,DM5,DM3,D0,D5]`.
2. `GET /api/boleto-notificacao/admin/config`: `dias`, `etapas`, `mensagens` (uma por etapa) e
   `variaveisIgnoradas`.
3. Dry-run pelo painel (`dryRun` e `sync`): uma linha por etapa, com o texto renderizado na amostra.

### Banco e painel

- Migration `20261207120000_regua_boleto_por_dias`: `tipoMensagem` de `BoletoNotificacaoExecucao` e
  `BoletoNotificacaoLog` deixa de ser `ENUM` e vira `VARCHAR(10)`. As linhas existentes e os índices
  (inclusive a unique de idempotência) ficam como estão.
- O painel lê as etapas de `etapas` da resposta de `/config`. A versão anterior da página, com as seis
  etapas fixas, quebra num deploy com régua por dias: publique o painel junto.
- Código: regra em `domain/regua-tipos.ts` (`tipoDoDia`, `etapasDaRegua`) e `domain/regua-janelas.ts`
  (`RegrasDeJanela.dias`); configuração em `config/boleto-notificacao.config.ts` (`parseRegua`). O
  caminho da régua padrão não foi alterado. Testes: `domain/regua-por-dias.spec.ts`,
  `config/boleto-notificacao.config.spec.ts`, `services/boleto-notificacao.regua-por-dias.spec.ts` e
  `test/integracao/regua-log.integration-spec.ts`.
