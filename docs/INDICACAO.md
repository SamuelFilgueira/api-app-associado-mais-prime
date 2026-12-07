# Indicação de novos clientes

O associado indica um novo cliente de duas formas, e o painel consulta tudo num lugar só.
Módulo `src/indicacao`.

| Caminho | Quem preenche | `origem` |
|---|---|---|
| Formulário do app (tela "Indicação") | O associado, com os dados de quem ele indica | `APP` |
| Link de indicação (página web pública) | A própria pessoa indicada, depois de abrir o link do associado | `LINK` |

## Código de indicação

Cada associado tem **um código de indicação** — é ele que vai no link (`?codigo=K7M2QX9D`) e é por ele
que o painel encontra e valida as indicações de cada um. **O id da conta nunca sai em rota pública**:
id é sequencial, e quem troca o número na URL chega na conta do vizinho.

- 8 caracteres de um alfabeto de 31 (`23456789ABCDEFGHJKMNPQRSTUVWXYZ`: sem `0/O` e `1/I/L`, que se
  confundem ao ler ou ditar). São ~850 bilhões de combinações.
- Sorteado com `crypto.randomInt`; não é derivado do id, do CPF nem da data.
- Criado na primeira vez em que é pedido (ao abrir a tela de indicação ou ao indicar pelo app) e nunca
  mais trocado. Tabela `CodigoDeIndicacao` (`userId` como chave, `codigo` único).
- A leitura aceita minúsculas, espaços e hífen (`k7m2-qx9d` é o mesmo código).
- Código que não existe, fora do formato ou de conta inativa recebe **o mesmo 404**
  `INDICADOR_NAO_ENCONTRADO` — a rota pública não diz qual dos três foi.

Toda indicação grava o código de quem indicou (`Indicacao.indicadorCodigo`), venha do app ou do link.

## Dados da indicação

Os quatro campos são **obrigatórios**.

| Campo | Regra | Gravado como |
|---|---|---|
| `nome` | 3 a 150 caracteres, com ao menos uma letra | Sem espaços repetidos |
| `telefone` | Com DDD: 10 dígitos (fixo) ou 11 (celular, começando em 9). Aceita máscara e `+55` | Só dígitos |
| `placa` | Padrão antigo (`AAA9999`) ou Mercosul (`AAA9A99`), com ou sem hífen | Maiúsculas, sem hífen |
| `email` | Formato de e-mail, até 150 caracteres | Minúsculas |

A regra é uma só (`domain/indicacao.ts`) para o app e para o link. Campo ausente ou inválido responde
**422** com `code` `INDICACAO_<CAMPO>_INVALIDO`, `campo` e a mensagem para exibir.

Cada indicação guarda o retrato de quem indicou (`indicadorCodigo`, `indicadorNome`, `indicadorCpf` e
o id interno), a base (`baseOrigin`, a do associado), IP e User-Agent de quem enviou. Não há FK para
`user`: o histórico sobrevive à remoção da conta.

**Não há limite de indicações por telefone.** A mesma pessoa pode ser indicada mais de uma vez, pelo
mesmo associado ou por outros; cada envio vira uma linha, e o painel mostra todas com a data.

## Rotas

### App (JWT do associado; token do painel é recusado)

| Rota | O que faz |
|---|---|
| `POST /api/indicacao` | Corpo `{ nome, telefone, placa, email }`. **201** com `{ id, origem: "APP", nome, telefone, placa, email, criadoEm }`. Aceita `Idempotency-Key`: o reenvio da mesma tentativa (resposta perdida, toque repetido) devolve a indicação já gravada |
| `GET /api/indicacao/meu-link` | `{ codigo, link }`. `link` é `null` enquanto `INDICACAO_PAGINA_URL` não estiver configurada |

### Página do link (públicas, sem autenticação)

| Rota | O que faz |
|---|---|
| `GET /api/indicacao/publico/:codigo` | `{ codigo, nome }` — só o **primeiro nome** de quem indicou. Código inválido: **404** `INDICADOR_NAO_ENCONTRADO` |
| `POST /api/indicacao/publico/:codigo` | Mesmo corpo do app. **201** `{ registrada: true }`. A base é a do associado dono do código |

São públicas de propósito (quem recebe o link ainda não é associado) e estão na lista de
`src/infra/auth/rotas-publicas.seguranca.spec.ts`. Limite de requisições: consulta 30/min por IP
(`indicacao_link`); envio 5/h por telefone e 60/h por IP (`indicacao_publica`). No app, 30/h por
associado (`indicacao`).

### Painel (perfis `INDICACAO` e `ADMIN`)

`GET /api/admin/indicacoes?busca=&codigo=&origem=&pagina=&porPagina=`

| Parâmetro | O que procura |
|---|---|
| `busca` | Texto livre: nome do indicado, nome de quem indicou, placa (com ou sem hífen, inteira ou um trecho), telefone (4+ dígitos), CPF de quem indicou (11 dígitos) ou código de indicação completo. Sem acento e sem maiúsculas |
| `codigo` | Código de indicação de quem indicou, inteiro ou só o começo |
| `origem` | `APP` ou `LINK` |
| `pagina`, `porPagina` | Padrão 1 e 20; máximo 100 por página |

Resposta: `{ pagina, porPagina, total, itens }`, da mais recente para a mais antiga. Cada item:
`id, origem, baseOrigin, nome, telefone, placa, email, indicadorCodigo, indicadorNome, indicadorCpf, criadoEm`.
O id de quem indicou não vai na resposta.

## Perfil `INDICACAO` do painel

Valor novo em `AdminPanelRole` (enum do Prisma e `src/infra/enums/admin-panel-role.enum.ts`). Enxerga
só a tela de indicações; o `ADMIN` enxerga tudo, como sempre. Usuários com o perfil são criados em
"Usuários do Painel".

## Configuração

| Variável | Para quê |
|---|---|
| `INDICACAO_PAGINA_URL` | Endereço público da página de indicação do deploy (ex.: `https://indique.exemplo.com.br`). O link do associado é essa URL com `?codigo=<código>` |
| `CORS_ORIGINS` | Se estiver definida, precisa incluir a origem da página de indicação — o navegador chama a API direto |

Migration: `20261201150000_indicacao` (tabelas `CodigoDeIndicacao` e `Indicacao`, e o valor `INDICACAO`
no enum de perfis).

## Analytics

Tela `screen_indicacao`, formulário `form_indicacao` e ações `referral_link_copied` e
`referral_link_shared` entraram nas allowlists (`src/analytics/constants/analytics-allowlists.ts`).

## Testes

| Arquivo | O que cobre |
|---|---|
| `src/indicacao/domain/indicacao.spec.ts` | Regra pura: código, campos, link, busca, paginação |
| `src/indicacao/services/indicacao.spec.ts` | Casos de uso contra o repositório em memória (código único, colisão de sorteio, app, link, painel) |
| `src/indicacao/controllers/indicacao.controller.seguranca.spec.ts` | Guards reais: app, painel (por perfil) e rotas públicas; id no lugar do código → 404 |
| `test/integracao/indicacao.integration-spec.ts` | Índices únicos do código sob concorrência e busca com a collation real |
