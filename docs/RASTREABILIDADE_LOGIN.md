# Rastreabilidade de login do app

Quantos logins de um associado estão ativos, em quais aparelhos, e o histórico de acessos à conta
(login, senha errada, logout, encerramento de sessão), com IP, User-Agent e modelo do aparelho.
Módulo `src/auth`.

## Como funciona

- Todo login do app (`POST /api/auth/login` e o login automático do `POST /api/associado/primeiro-acesso`)
  abre uma **sessão** (`SessaoLogin`). O id da sessão vai no JWT como claim `sid`.
- A cada requisição autenticada, o `JwtStrategy` verifica a sessão de tokens com `sid`: encerrada,
  vencida, inexistente ou de outro usuário → **401** `Sua sessão foi encerrada. Faça login novamente.`
- Todo evento de acesso vira uma linha em `AcessoContaLog` (histórico da conta).

| Evento (`tipo`) | Quando |
|---|---|
| `LOGIN` | Login com CPF e senha |
| `PRIMEIRO_ACESSO` | Conta criada (ou retomada) pelo primeiro acesso, já com token |
| `LOGIN_FALHOU` | CPF de conta existente com a senha errada (CPF sem conta não é gravado) |
| `LOGOUT` | O aparelho saiu da conta |
| `SESSAO_ENCERRADA` | Encerrada por outro caminho; `motivo` diz qual |

Motivos de encerramento (`SessaoLogin.motivoEncerramento`, `AcessoContaLog.motivo`): `LOGOUT`,
`ENCERRADA_PELO_ASSOCIADO`, `ENCERRADA_PELO_PAINEL`, `SUBSTITUIDA_NO_MESMO_DISPOSITIVO`,
`SENHA_ALTERADA`, `SENHA_REDEFINIDA_POR_ADMIN`.
O campo `ator` registra quem causou: `associado:<id>`, `painel:<id do usuário do painel>` ou
`admin-app:<id>` (ADMIN legado do app).

**Sessão ativa** = não encerrada e dentro do prazo do token (300 dias, o mesmo `expiresIn` do JWT).
Novo login com o mesmo `dispositivo.id` encerra a sessão anterior daquele aparelho, para a contagem
de logins ativos refletir os aparelhos de verdade.

**Última atividade**: a verificação guarda o estado da sessão no Redis por ~5 min; a cada ida ao
banco grava `ultimaAtividadeEm` e `ultimoIp`. Encerrar uma sessão apaga a chave na hora — o token cai
na requisição seguinte, em qualquer processo.

## Troca e redefinição de senha

| Quem troca | Rota | O que acontece com os logins |
|---|---|---|
| O próprio associado (inclusive a troca obrigatória do primeiro acesso) | `PATCH /api/associado/:id/password` com o token do app | Caem as **outras** sessões (`SENHA_ALTERADA`). A do aparelho que trocou continua: o app segue usando o mesmo token depois do PATCH |
| Painel (ou ADMIN legado do app na conta de outro) | `PATCH /api/associado/:id/password` com o token do painel | Caem **todas** as sessões do associado (`SENHA_REDEFINIDA_POR_ADMIN`, `ator = painel:<id>`) |
| "Esqueci minha senha" | `POST /api/auth/reset-password` | **Nada cai.** A rota é pública e só pede o CPF; revogar nela deixaria qualquer pessoa derrubar os aparelhos de outra. Como o reset marca `primeiroLogin`, o associado troca a senha temporária no próximo login, e é aí que os outros aparelhos caem |

- As respostas das duas rotas não mudaram.
- A redefinição pelo painel (ou ADMIN na conta de outro) também **zera as tentativas de login do CPF**
  (política `autenticacao`: 5 falhas por minuto, 20 por hora). Sem isso, quem pedia o reset depois de
  errar a senha várias vezes seguia recebendo 429 com a senha certa até a janela vencer — e o app
  mostrava "senha incorreta". Roda antes de gravar a senha; com o Redis fora a rota responde 503 e nada
  muda. A troca pelo próprio associado e o "Esqueci minha senha" não mexem no limite.
- Enquanto bloqueado, o associado recebe no 429 a explicação (tentativas, quanto falta e "entre em
  contato com o suporte") — ver `docs/OPERACAO_E_DEPLOY.md` §7. O reset pelo painel não passa por
  esses limites: funciona na hora, com o login ou a recuperação de senha do associado bloqueados.
- A revogação roda **antes** de gravar a senha nova: se falhar, a senha não muda e o erro volta ao
  chamador (pode repetir). Senha inválida (400), conta inexistente (404) ou conta de outro (403) não
  derrubam nada.
- Token antigo (sem `sid`) não pode ser revogado: quem troca com ele continua conectado, e quem só tem
  token antigo nos outros aparelhos também. A cobertura completa vem conforme os associados fazem login
  de novo.
- Regra em `revogacaoNaTrocaDeSenha` (`src/auth/domain/sessao-login.ts`), executada por
  `EncerrarSessaoService.aposTrocaDeSenha`, chamado de `AssociadoService.changePassword`.

## O que o app precisa mandar (opcional)

No corpo do login e do primeiro acesso, o campo `dispositivo` (todos os itens opcionais):

```json
{
  "cpf": "...",
  "password": "...",
  "dispositivo": {
    "id": "UUID da instalação, gerado e guardado pelo app",
    "nome": "Celular da Maria",
    "modelo": "iPhone 15",
    "fabricante": "Apple",
    "plataforma": "ios",
    "versaoSistema": "18.1",
    "versaoApp": "2.4.0"
  }
}
```

Com `expo-device`/`expo-application`: `Device.modelName`, `Device.manufacturer`, `Device.osName`,
`Device.osVersion`, `Device.deviceName`, `Application.nativeApplicationVersion`. O `id` deve ser um
UUID por instalação (gerado uma vez e guardado no `SecureStore`), não um identificador de hardware.

O campo é tolerante: aceito sem validação de tipo, limpo e cortado no tamanho da coluna. Um valor
inesperado nunca impede o login. Sem ele (versões atuais do app), a sessão é registrada do mesmo jeito,
com a plataforma deduzida do User-Agent (`okhttp` → Android, `CFNetwork/Darwin` → iOS) e sem
substituição por aparelho.

Para o app tratar: 401 com a mensagem acima em qualquer rota → levar ao login (o comportamento de 401
que o app já tem).

## Rotas

App (`JwtAuthGuard` + `SomenteAssociadoGuard`; token do painel → 403):

| Rota | O quê |
|---|---|
| `GET /api/auth/sessoes` | `{ total, sessoes[] }` — logins ativos; `atual: true` no do token que consultou |
| `DELETE /api/auth/sessoes/:id` | Encerra um login (outro aparelho). 404 `SESSAO_NAO_ENCONTRADA` se não é dele ou já encerrado |
| `POST /api/auth/sessoes/encerrar-outras` | Sai de todos os outros aparelhos. `{ encerradas }` |
| `GET /api/auth/acessos?pagina=&porPagina=` | Histórico da conta, mais recente primeiro (padrão 20, máx. 100) |
| `POST /api/auth/logout` | Encerra a sessão do próprio token. `{ encerrada }` (`false` para token antigo) |

Painel (`AdminPanelRoleGuard`, perfil **ADMIN**):

| Rota | O quê |
|---|---|
| `GET /api/admin/associados/:userId/sessoes` | Logins ativos do associado |
| `GET /api/admin/associados/:userId/acessos?pagina=&porPagina=` | Histórico de acessos |
| `DELETE /api/admin/associados/:userId/sessoes/:id` | Encerra um login |
| `POST /api/admin/associados/:userId/sessoes/encerrar-todas` | Encerra todos (conta comprometida, aparelho perdido) |

Cada sessão traz: `id`, `origem`, `dispositivoId`, `dispositivoNome`, `dispositivoModelo`, `fabricante`,
`plataforma`, `versaoSistema`, `versaoApp`, `ipCriacao`, `userAgent`, `criadaEm`, `expiraEm`,
`ultimaAtividadeEm`, `ultimoIp` (e os campos de encerramento, nulos nas ativas).

## Compatibilidade

- **Resposta do login não mudou** (`{ access_token }`); a claim `sid` é aditiva.
- **Token emitido antes desta mudança** (sem `sid`) continua valendo até vencer e não passa pela
  verificação de sessão; ele só não aparece na lista de sessões. A lista passa a refletir a realidade
  conforme os associados fazem login de novo.
- Token do painel não tem sessão; nada muda para ele.
- O login agora grava no banco antes de emitir o token: se a gravação falhar, o login falha (um token
  sem sessão registrada seria recusado). **A migration `20261201100000_rastreabilidade_login` precisa
  estar aplicada antes do deploy do código.**

## Falhas

- Redis fora: a verificação vai ao banco em toda requisição (mais carga, mesmo resultado).
- Banco **e** Redis fora: a requisição é liberada (o token segue assinado e no prazo) e conta em
  `auth_sessao_verificacao_total{resultado="indisponivel"}`. Decisão para a queda do banco não
  derrubar rotas que nem dependem dele; uma sessão encerrada pode passar durante a queda.
- Falha ao gravar a última atividade não recusa a requisição; conta em
  `auth_sessao_atividade_falha_total`.

## Métricas

- `auth_login_total{origem=login|primeiro_acesso, resultado=sucesso|senha_invalida|conta_inexistente}`
- `auth_sessao_verificacao_total{resultado=ativa|encerrada|inexistente|indisponivel}`
- `auth_sessao_atividade_falha_total`

## Código

| Camada | Arquivo |
|---|---|
| Regra pura | `src/auth/domain/sessao-login.ts` |
| Banco | `src/auth/repositories/sessao-login.repository.ts` (`updateMany` com `encerradaEm IS NULL` no `WHERE`; um evento por sessão encerrada) |
| Casos de uso | `src/auth/services/sessoes/` — `abrir-sessao`, `verificar-sessao`, `encerrar-sessao`, `consultar-acessos`, `registrar-falha-de-login` |
| Rotas | `src/auth/controllers/sessoes.controller.ts` (app), `sessoes-admin.controller.ts` (painel) |
| Borda | `src/auth/strategies/jwt.strategy.ts` (verificação), `src/infra/auth/contexto-de-acesso.ts` (IP e User-Agent pelo `req.ip`, que respeita o `trust proxy`) |

Testes: `src/auth/domain/sessao-login.spec.ts`, `src/auth/services/sessoes/sessoes.spec.ts`,
`src/auth/controllers/sessoes.controller.seguranca.spec.ts` (guards reais),
`src/associado/controllers/troca-de-senha.seguranca.spec.ts` (troca de senha com guards e sessões reais),
`test/integracao/sessao-login.integration-spec.ts` (MariaDB e Redis reais, encerramento concorrente) e
`test/integracao/sessao-login-http.integration-spec.ts` (fiação real do `AuthModule`, ponta a ponta).

## Próximos passos possíveis (não implementados)

- Recusar tokens antigos (sem `sid`) emitidos antes da última troca de senha (mudaria o comportamento
  de todos os tokens antigos; decidir antes).
- No app: interceptor de 401 que leve ao login (hoje cada tela trata o 401 sozinha).
- Retenção de `AcessoContaLog` (hoje não expira; entraria em `src/config/retencao.config.ts`).
- Alerta de força bruta sobre `auth_login_total{resultado="senha_invalida"}` em `ops/alertas/regras.yml`.
- Tela no app ("Aparelhos conectados") e no painel consumindo as rotas acima.
