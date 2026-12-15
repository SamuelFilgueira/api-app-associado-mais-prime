# Contrato app × API — ajustes de 2026-12

Resultado da revisão do app do associado (núcleo comum às marcas) contra esta API. Aqui está o que
mudou **no backend**; o lado do app está em `docs/SESSAO_E_CONTRATO_COM_A_API.md` do repositório do app.

Regra seguida em todos os itens: **nenhuma rota do app mudou de contrato e nenhum perfil mudou de
escopo**. Tudo é rota nova, campo opcional novo ou correção que as versões instaladas não percebem.

## 1. Resgate de cupom do clube (Alloyal)

| | |
|---|---|
| Rota nova | `POST /api/alloyal/organizations/:organization_id/orders` (200) |
| Mantida | `GET /api/alloyal/organizations/:organization_id/orders?coupon_id=` |

O app sempre fez `POST` nessa rota; o backend só tinha `GET`, então o resgate de cupom com código e por
QR Code respondia 404. A rota nova aceita o que o app já manda:

- `coupon_id` na query **ou** no corpo;
- sem `confirmation_key`: resgate com código — mesma chamada à Alloyal da rota `GET`
  (contrato de erro `cupomResgatarComCodigo`);
- com `confirmation_key` no corpo (CNPJ lido do QR Code da loja): resgate presencial —
  `POST /organizations/:id/orders` na Alloyal com `{ coupon_id, confirmation_key }`
  (porta `AlloyalGateway.resgatarCupomPresencial`, contrato de erro `cupomResgatarPresencial`,
  500 "Erro ao resgatar cupom via QR Code").

> **A confirmar em homologação:** o formato do `POST` presencial na Alloyal foi montado a partir do que o
> app envia; não há registro de uma chamada dessas ter funcionado antes. Resgatar um cupom de QR Code
> real antes de divulgar.

## 2. Token de push: um aparelho, uma conta

- `POST /api/notifications/register-token` (inalterada por fora): antes de gravar, tira o mesmo token de
  qualquer **outra** conta. Antes, depois de trocar de conta no mesmo aparelho, as duas contas ficavam
  com o token e o push de ignição/boleto de uma chegava para quem estava logado na outra. Vale também
  para as versões instaladas do app.
- **Rota nova** `POST /api/notifications/unregister-token` — corpo `{ expoPushToken }`, guards
  `JwtAuthGuard` + `SomenteAssociadoGuard`, resposta `{ success: true, removido: boolean }`. Apaga o token
  só se ele ainda for o da conta do JWT (token de outra conta ou já trocado → `removido: false`). O app
  chama na saída, antes de `POST /auth/logout`.
- Índice `User_expoPushToken_idx` em `user.expoPushToken` (migration
  `20261208120000_user_expo_push_token_idx`) — a limpeza por token deixa de varrer a tabela.

## 3. Indicador de revistoria (`UserVehicle.reinspectionRequired`)

- `PATCH /api/sga/set-revistoria` só altera veículo do usuário do token. Chassi de outra conta responde o
  mesmo 404 de chassi inexistente ("Veículo não encontrado para o chassi informado"). Antes qualquer
  associado alterava a marcação de qualquer chassi.
- `GET /api/sga/veiculos` passa a gravar o indicador na própria sincronização dos veículos, com o mesmo
  valor de `revistoria_obrigatoria` (regra de `src/config/revistoria-regra.config.ts`). Não há escrita a
  mais: o campo entra no upsert que já existia.
- O app novo deixa de chamar `set-revistoria` (era um `PATCH` por veículo a cada carga da Home) e passa a
  ler `revistoria_obrigatoria` e `template_revistoria`. A rota fica para as versões instaladas.

## 4. Postos: filtro e ordenação

`POST /api/postos/buscar` aceita dois campos opcionais que o app já enviava e o `ValidationPipe`
descartava:

| Campo | Valores | Efeito |
|---|---|---|
| `tipoCombustivel` | título do combustível (sem diferenciar maiúsculas) | só postos que vendem o combustível |
| `ordenacao` | `distancia` (padrão), `preco`, `economia` | `preco`: menor preço Clubgas primeiro; `economia`: maior diferença bomba − Clubgas primeiro |

- Ausente, `distancia` ou valor desconhecido: a ordem do Clubgas é devolvida **como veio** — as versões
  instaladas (que sempre mandam `distancia`) não veem diferença.
- O filtro roda **antes** da paginação, sobre a lista completa já em cache: a página 2 de um filtro é a
  página 2 do filtro, não um recorte da página 2 geral. Regra pura em
  `src/postos/domain/busca-de-postos.ts` (`filtrarEOrdenarPostos`).

## 5. Analytics

Entraram na allowlist a tela `screen_menu` e as ações `sos_sheet_opened`,
`app_update_required_shown`, `app_update_required_open_store` e `app_update_check_error` — o app já
enviava e o backend descartava em silêncio.

## 6. O que o app passou a usar e já existia

| Recurso | Onde |
|---|---|
| `dispositivo` no corpo de `POST /auth/login` e `POST /associado/primeiro-acesso` | `docs/RASTREABILIDADE_LOGIN.md` |
| `access_token` devolvido por `POST /associado/primeiro-acesso` (o app fazia um segundo login) | `AssociadoService.primeiroAcesso` |
| `POST /auth/logout` na saída | `docs/RASTREABILIDADE_LOGIN.md` |
| 401 de sessão encerrada → app volta ao login com a `message` do backend | `JwtStrategy` + `VerificarSessaoService` |
| `Idempotency-Key` em raspar, comprar na loja e resgatar cupom de parceiro direto | `IdempotenciaService` |
| `code`, `retryAfter` e `requestId` do corpo de erro | `AllExceptionsFilter` |
| `bloqueio` no 429 de conta bloqueada (login, recuperação de senha, primeiro acesso): a `message` já vem pronta para a caixa de erro — tentativas, espera e suporte. Opcional: sem ele o app monta o texto pelo `retryAfter` | `docs/OPERACAO_E_DEPLOY.md` §7 |
| `revistoria_obrigatoria` e `template_revistoria` | `docs/REVISTORIA_REGRAS_POR_EMPRESA.md` |

## 7. Testes

- Unitários: `alloyal-api.controller.rotas.spec.ts`, `alloyal-erro-de-contrato.spec.ts`,
  `alloyal.client.spec.ts`, `push-token.service.spec.ts`, `busca-de-postos.spec.ts`,
  `postos.service.spec.ts`, `sga-consulta.service.spec.ts`, `sga.controller.spec.ts`.
- Segurança (guard real): `rotas-operacionais.seguranca.spec.ts` cobre
  `POST /notifications/unregister-token` (401 sem token, 403 com token do painel, 400 sem o campo).
- Integração (MariaDB real): `test/integracao/push-token.integration-spec.ts` — índice da migration,
  troca de conta no mesmo aparelho, saída, e posse/gravação do indicador de revistoria.

## 8. Pendências que dependem de decisão

1. **Carrossel da Home** — `GET /api/slider` é do painel (perfil MARKETING) e o app chama um caminho sem
   `/api`: o carrossel nunca carregou. Falta decidir se o associado deve ver o carrossel (rota de leitura
   própria para o app).
2. **Saque de cashback** — o DTO de `POST /alloyal/cashback_transfer_requests` não tem decorators, então
   o `cpf` enviado pelo app é descartado e a Alloyal recebe `{}`. Confirmar com a Alloyal se o corpo
   precisa do CPF antes de mexer.
3. **Finalização da revistoria pelo servidor** — hoje quem chama `PATCH /reinspection/finalizar` é a Home
   do app, quando vê o veículo ATIVO. Passar isso para a sincronização de veículos muda quem dispara a
   transição.
4. **`PrimeiroLoginGuard`** — existe e não está aplicado em nenhuma rota.
5. **Documentos** — `GET /api/documentos` devolve todos os documentos; quem filtra por visibilidade é o
   app.
6. **Boletos** — `POST /sga/boleto/listar` devolve o erro do SGA com status 2xx (contrato mantido). O app
   não tem como separar "sem boletos" (404 do SGA) de "SGA fora do ar". Um sinal aditivo (header ou
   campo) resolveria sem mudar o corpo.
7. **Bloqueio de associado depois do login** — `GET /associado/verificar-situacao/:cpf` responde 403 tanto
   para associado sem acesso quanto para SGA indisponível (só o texto muda). Por isso o app só confere a
   situação no login. Conferir também na abertura do app exige um `code` que separe os dois casos.
