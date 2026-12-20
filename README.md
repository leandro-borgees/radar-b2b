# Radar B2B

## Visão

Aplicação web multiempresa (cada **operação** é um workspace isolado) para a operação comercial B2B. Pelo código, reúne:

- **CRM**: empresas, contatos, funil, triagem de oportunidades e contas protegidas.
- **Radar de eventos**: fontes de eventos, coleta, importação CSV e revisão de correspondências.
- **WhatsApp**: conexão com a WhatsApp Cloud API, envios, agendamentos, modelos, automações e sequências.
- **Reativação** de clientes a partir de pedidos anteriores.
- **Sites e páginas públicas**, com domínio próprio verificado por DNS, cotação pública e propostas.
- **Cotações, artes, produção com parceiros e financeiro** por ordem.
- **Anúncios** (Google Ads - Busca, e Instagram Ads), métricas e conversões offline.
- **Relatórios**, exportação CSV e auditoria.

A operação é descrita em `docs/contratos.md`. Integrações e limites de cada provedor estão em `docs/integracoes.md` e `docs/anuncios.md`. Operação do dia a dia está em `docs/operacao.md`. O que está implementado, parcial ou não verificado está em `docs/matriz-requisitos.md`.

**Estado atual:** o código e os testes unitários existem. Nada foi verificado ao vivo com WhatsApp, Google, Meta ou OpenAI, nem em navegador. Ver a matriz antes de usar em produção.

## Requisitos

Ambiente de desenvolvimento e produção:

- Node.js e npm. O projeto não declara versão de Node (`engines` ausente); use uma versão compatível com Next.js 16.5.3 e React 19.3.1.
- Projeto Supabase (Postgres, Auth e Storage). Serviços usados pelo código: Auth (login e convites), tabelas do schema `public`, bucket `catalog` e bucket `private-files`.
- Para os canais opcionais: app na Meta (WhatsApp Business Platform e Marketing API), projeto no Google Cloud (OAuth, Google Ads API e Data Manager API) e chave da OpenAI.

Dependências principais: Next.js 16.5.3, React 19.3.1, `@supabase/ssr`, `@supabase/supabase-js`, Zod 4, Vitest 5, tsx e ESLint 10.

## Instalação

1. Instalar as dependências:

   ```bash
   npm install
   ```

2. Criar o arquivo de ambiente a partir do modelo e preencher os valores. Nunca versionar `.env.local` (já está no `.gitignore`):

   ```bash
   cp .env.example .env.local
   ```

3. Aplicar as migrações de `supabase/migrations` no projeto Supabase, em ordem (0001 a 0005). Ver a seção de migrações abaixo antes de aplicar a 0005.

4. Criar a operação e, se necessário, convidar o proprietário (ver "Primeiro acesso do proprietário"):

   ```bash
   npm run bootstrap -- --owner <email>
   ```

5. Subir o servidor de desenvolvimento:

   ```bash
   npm run dev
   ```

   Acesse `http://localhost:3000`.

## Variáveis de ambiente

O modelo está em `.env.example`. Os nomes abaixo são os que o código lê.

| Variável | Obrigatória | Uso |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Sim | URL do projeto Supabase (`src/lib/env.ts`). |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Sim | Chave pública, usada pelo proxy e pelo cliente com sessão do usuário. |
| `SUPABASE_SERVICE_ROLE_KEY` | Sim (servidor e worker) | Cliente `adminClient`, que ignora RLS. Nunca expor ao navegador. |
| `APP_ENCRYPTION_KEY` | Sim para canais | Chave de 32 bytes em base64 para cifrar tokens (`src/lib/crypto.ts`, AES-256-GCM). Sem a chave original, os tokens já salvos não podem ser decifrados. Guardar em local seguro. |
| `NEXT_PUBLIC_APP_URL` | Recomendada | Base dos links de convite, das URLs de retorno do OAuth e do domínio do app. Padrão no código: `http://localhost:3000`. |
| `ALLOW_LIVE_SEND` | Não (padrão `false`) | Só `"true"` libera envio real pela WhatsApp. Ver "Autorizações antes de agir". |
| `ALLOW_LIVE_ADS` | Não (padrão `false`) | Só `"true"` libera a criação real de campanhas, sempre pausadas. |
| `ALLOW_LIVE_CONVERSIONS` | Não (padrão `false`) | Só `"true"` libera o envio real de conversões ao Google e à Meta. |
| `WHATSAPP_APP_SECRET` | Para webhook | Valida a assinatura `X-Hub-Signature-256`. Sem ela, o webhook recusa as chamadas. |
| `WHATSAPP_VERIFY_TOKEN` | Para webhook | Token da verificação `hub.verify_token` do webhook. Sem ele, a verificação responde 403. |
| `GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET` | Para Google Ads | Cliente OAuth do projeto Google Cloud. |
| `GOOGLE_ADS_DEVELOPER_TOKEN` | Não | Enviado à API só se definido. Ver a pendência em `docs/integracoes.md`. |
| `META_APP_ID` / `META_APP_SECRET` | Para Instagram Ads e WhatsApp (conversões) | Credenciais do app na Meta. |
| `OPENAI_API_KEY` / `OPENAI_MODEL` | Não | Recursos de IA assistida (módulo `src/modules/ai`). |
| `OPENAI_MONTHLY_TOKEN_LIMIT` | Não (padrão `200000`) | Limite mensal de tokens por operação. |

## Migrações

Arquivos em `supabase/migrations`. Não há migração de desfazer (rollback) no repositório.

| Arquivo | Conteúdo |
|---|---|
| `0001_tenancy.sql` | Organizações, operações (`workspaces`), papéis (`member_role`), vínculos, convites, parceiros, auditoria, fila de jobs (`claim_jobs`), limite de taxa (`hit_rate_limit`) e RLS base. |
| `0002_crm_radar.sql` | Empresas, contatos, contas protegidas, etapas do funil, fontes e eventos do radar, participações, oportunidades, atividades e tarefas. |
| `0003_sales_production.sql` | Domínios, catálogo, páginas, pedidos de cotação, cotações e versões, custos, links e decisões de proposta, artes, ordens de produção e financeiro. Inclui `respond_proposal`. |
| `0004_channels.sql` | Conexões e segredos, conversas, mensagens, modelos, automações, sequências, eventos de webhook, campanhas, métricas, conversões, importações, pedidos passados e uso de IA. |
| `0005_hardening.sql` | Endurecimento de regras (gatilhos e políticas) e tabela de rascunhos de reativação. |

**Estado das migrações (informação a confirmar):**

- O responsável informou que as migrações estão aplicadas no projeto Radar B2B. Esta documentação não tem acesso ao Supabase e não confirmou isso.
- `docs/contratos.md` registra 0001 a 0004 como aplicadas.
- O próprio cabeçalho de `0005_hardening.sql` diz "NÃO APLICADO e não testado" e, em outras seções, "pendente" e "opcional". Antes de considerar o banco de produção completo, confirme no banco se a 0005 foi aplicada. Se não foi, decida se ela entra.
- O arquivo usa `create function`, `create trigger` e `create policy` sem `if not exists` nem `or replace`. Aplicar duas vezes falha.
- Itens da 0005 que dependem de código ou que o código já contorna estão marcados nos comentários do próprio arquivo.

## Comandos

| Comando | O que faz |
|---|---|
| `npm run dev` | Servidor de desenvolvimento do Next.js. |
| `npm run build` | Build de produção (`next build`). |
| `npm start` | Sobe o build gerado (`next start`). |
| `npm run worker` | Processo do worker (`tsx --env-file=.env.local src/worker/index.ts`). Roda em loop, a cada 30 s. Com `npm run worker -- --once`, executa um único ciclo. |
| `npm run bootstrap -- --owner <email>` | Cria a operação Geobrindes (se não existir) e, com `--owner`, gera o link de convite do proprietário. Ver a seção abaixo. |
| `npm test` | Testes unitários com Vitest (`tests/**/*.test.ts`). |
| `npm run typecheck` | `next typegen` seguido de `tsc --noEmit`. |
| `npm run lint` | ESLint. |

## Primeiro acesso do proprietário

Fluxo previsto pelo código:

1. `npm run bootstrap -- --owner <email>` (com `.env.local` configurado).
2. O script cria a organização e a operação de slug `geobrindes`, as etapas padrão do funil e o parceiro "Print Show". Esses valores estão fixos em `scripts/bootstrap.ts`. Se a operação já existir, esta etapa é pulada.
3. Com `--owner`, o script chama `auth.admin.inviteUserByEmail(email)`. O Supabase envia o e-mail de convite e cria o usuário. Em seguida, grava o vínculo `owner` na tabela `memberships`.
4. Se o e-mail já estiver cadastrado, `inviteUserByEmail` retorna erro e o script para antes de criar o vínculo (leitura do código, não testado).

3. O comando imprime um link `/convite/[token]`, válido por 7 dias. Abra-o e defina a senha. Nenhum e-mail é enviado pelo script.

No Supabase (Authentication > URL Configuration), libere `${NEXT_PUBLIC_APP_URL}/convite/*/confirmar` e mantenha a confirmação de e-mail ativa. Este fluxo ainda não foi testado ao vivo. Não há "esqueci a senha".

Depois do acesso, o proprietário convida a equipe por `/configuracoes/equipe`.

## Estrutura resumida

- `src/app`: rotas (App Router). Telas internas em `src/app/(app)`, páginas públicas em `src/app/s`, `src/app/p` e `src/app/arte`, APIs em `src/app/api`.
- `src/modules`: regras de domínio por área (`crm`, `radar`, `whatsapp`, `reactivation`, `ads`, `sales`, `production`, `site`, `reports`, `ai`).
- `src/worker/index.ts`: processo de jobs e agendador.
- `src/lib`: autenticação, papéis, clientes Supabase, criptografia, jobs e variáveis de ambiente.
- `supabase/migrations`: schema, RLS e gatilhos.
- `scripts/bootstrap.ts`: criação da operação e primeiro convite.
- `tests`: testes unitários (11 arquivos).
- `docs`: documentação de operação, requisitos, anúncios, integrações e contratos entre frentes.

## Documentação relacionada

- `docs/operacao.md`: worker, observabilidade, reprocessamento, exportação, backup, publicação, canais e autorizações.
- `docs/matriz-requisitos.md`: requisitos com rota, estados, evidência e status.
- `docs/anuncios.md`: regras de anúncios e conversões, com o que está confirmado e o que não está.
- `docs/integracoes.md`: conferência das APIs de Google, Meta e WhatsApp.
- `docs/contratos.md`: convenções entre as partes do código.
