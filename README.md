# Radar B2B

## Visão

Aplicação web multiempresa (cada **operação** é um workspace isolado) para a operação comercial B2B. Pelo código, reúne:

- **CRM**: empresas, contatos, funil, triagem de oportunidades e contas protegidas.
- **Radar de eventos**: fontes de eventos, coleta, importação CSV e revisão de correspondências.
- **WhatsApp**: conexão com a WhatsApp Cloud API, envios, agendamentos, modelos, automações, sequências e cadência de follow-up (D0, D3 e D7).
- **Cotações (orçamento), artes, produção e financeiro** por ordem.
- **Anúncios**: conexão com Google Ads e Meta, leitura de métricas e painel de funil. Sem criação de campanha e sem recomendação de mídia por IA.
- **Relatórios**, exportação CSV, privacidade (LGPD) e auditoria.

Fluxo principal: busca de empresa → WhatsApp → orçamento → fechamento. Em 28/12/2026 saíram módulos inteiros (diretor de IA, Skills, processos, estúdio, atendimento, reputação, conectores Google, reuniões, sazonal, aprendizado, site público, licitações, parceiros e reativação). O motivo e a lista estão em [o design](docs/superpowers/specs/2026-12-28-simplificacao-radar-design.md) e em [o plano](docs/superpowers/plans/2026-12-28-simplificacao-radar.md); o resumo do que ficou em [docs/radar-4.0/CONTINUACAO.md](docs/radar-4.0/CONTINUACAO.md).

A operação é descrita em `docs/contratos.md`. Integrações e limites de cada provedor estão em `docs/integracoes.md` e `docs/anuncios.md`. Operação do dia a dia está em `docs/operacao.md`. O que está implementado, parcial ou não verificado está em `docs/matriz-requisitos.md`.

Documentação da 3.8/3.9/4.0 (branch `radar-4.0`, não publicada): [continuação e índice](docs/radar-4.0/CONTINUACAO.md), [ativação](docs/radar-4.0/ATIVACAO.md), [conformidade](docs/radar-4.0/CONFORMIDADE.md) e [homologação](docs/radar-4.0/HOMOLOGACAO.md). O parágrafo abaixo é anterior.

**Estado atual (28/12/2026):** a `main` e a produção estão na 3.7, com migrações até a 0059. A branch `simplificacao-radar-4.0` (sobre `radar-4.0`) **não está publicada** e traz as migrações 0060 a 0064 e a 0065, **não aplicadas**. A 0065 remove tabelas órfãs dos módulos cortados e só será aplicada a pedido do dono. **Nenhum provedor foi homologado**, não há staging. Pendências em [docs/radar-4.0/CONTINUACAO.md](docs/radar-4.0/CONTINUACAO.md).

Comece por `docs/radar-2.2/`: `ATIVACAO.md`, `MATRIZ_FUNCIONAL.md`, `HOMOLOGACAO.md`, `OPERACAO.md`, `INTEGRACOES.md`, `SEGURANCA.md`, `BACKUP_RESTORE.md`, `APRENDIZADO.md`, `CONTINUACAO.md` e `EXECUCAO.md`. Histórico em `docs/radar-2.1/` e `docs/radar-2.0/`.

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

3. Aplicar as migrações de `supabase/migrations` no projeto Supabase, em ordem (0001 a 0021; a 0025 só quando o dono pedir). Antes de aplicar em produção, siga `docs/radar-2.0/OPERACAO.md`, seção 4.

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
| `ALLOW_LIVE_SEND` | Não (padrão `false`) | Só `"true"` libera envio real por WhatsApp e e-mail, inclusive alertas ao operador. Ver `docs/radar-2.0/SEGURANCA.md`, seção 8. |
| `ALLOW_LIVE_ADS` | Não (padrão `false`) | Sem efeito desde o corte de 28/12/2026: não há mais criação de campanha. Só aparece como aviso na tela de setup. |
| `ALLOW_LIVE_SOCIAL` | Não (padrão `false`) | Só `"true"` libera a publicação na Página do Facebook e no Instagram, sempre com autorização por postagem (migração 0060; redirecionamento `/api/oauth/social/callback`). |
| `WORKER_CONCURRENCY` | Não (padrão 3) | Jobs simultâneos por processo do worker; 1 volta ao modo em série. |
| `WHATSAPP_APP_SECRET` | Para webhook | Valida a assinatura `X-Hub-Signature-256`. Sem ela, o webhook recusa as chamadas. |
| `WHATSAPP_VERIFY_TOKEN` | Para webhook | Token da verificação `hub.verify_token` do webhook. Sem ele, a verificação responde 403. |
| `GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET` | Para Google Ads | Cliente OAuth do projeto Google Cloud. |
| `GOOGLE_ADS_DEVELOPER_TOKEN` | Não | Enviado à API só se definido. Ver a pendência em `docs/integracoes.md`. |
| `META_APP_ID` / `META_APP_SECRET` | Para Instagram Ads e WhatsApp (conversões) | Credenciais do app na Meta. |
| `ANTHROPIC_API_KEY` | Não | IA assistida com Claude (módulo `src/modules/ai`). Tem prioridade sobre a OpenAI. Modelos usados: Sonnet 5.6 e Haiku 5.5. |
| `ANTHROPIC_MODEL` | Não (padrão `claude-sonnet-5-6`) | Modelo do Claude. Opus e acima são ignorados. |
| `OPENAI_API_KEY` / `OPENAI_MODEL` | Não | IA assistida com OpenAI, usada quando não há chave da Anthropic. |
| `AI_PROVIDER` | Não | `anthropic` ou `openai` força o provedor; se ele não estiver configurado, o resultado sai por regras simples. |
| `ANTHROPIC_MODEL_STANDARD` / `ANTHROPIC_MODEL_ECONOMY` / `OPENAI_MODEL_ECONOMY` | Não | Modelos por nível de tarefa. |
| `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET` | Para e-mail | Sem chave, simulado. |
| `RESEARCH_DAILY_LIMIT` / `RESEARCH_MONTHLY_LIMIT` / `RESEARCH_MAX_SEARCHES` | Não (20 / 300 / 4) | Cota diária e mensal de pesquisas pagas por operação (reserva atômica antes da API; sem a migração 0021 a pesquisa é bloqueada) e buscas por pesquisa. |
| `CRON_SECRET` | Na Vercel | Protege `/api/cron` e os detalhes de `/api/health`. |
| `OPENAI_MONTHLY_TOKEN_LIMIT` | Não (padrão `200000`) | Limite mensal de tokens por operação (entrada + saída), válido para Claude e OpenAI. |

Removidas do código no corte de 28/12/2026 (não são mais lidas): `ALLOW_LIVE_CONVERSIONS`, `ALLOW_LIVE_REVIEW_REPLIES`, `ALLOW_LIVE_GOOGLE_WRITES`, `META_LEADS_VERIFY_TOKEN`, `STUDIO_IMAGE_DAILY_LIMIT`, `OPENAI_IMAGE_MODEL`, `VIDEO_PROVIDER`, `RUNWAYML_API_SECRET`. Ainda aparecem só como aviso na tela de setup, sem efeito: `ALLOW_LIVE_ADS` (não há mais criação de campanha) e `ALLOW_LIVE_MEDIA` (não há mais geração de imagem ou vídeo).

## Migrações

Arquivos em `supabase/migrations`. Não há migração de desfazer (rollback) no repositório.

| Arquivo | Conteúdo |
|---|---|
| `0001_tenancy.sql` | Organizações, operações (`workspaces`), papéis (`member_role`), vínculos, convites, parceiros, auditoria, fila de jobs (`claim_jobs`), limite de taxa (`hit_rate_limit`) e RLS base. |
| `0002_crm_radar.sql` | Empresas, contatos, contas protegidas, etapas do funil, fontes e eventos do radar, participações, oportunidades, atividades e tarefas. |
| `0003_sales_production.sql` | Domínios, catálogo, páginas, pedidos de cotação, cotações e versões, custos, links e decisões de proposta, artes, ordens de produção e financeiro. Inclui `respond_proposal`. |
| `0004_channels.sql` | Conexões e segredos, conversas, mensagens, modelos, automações, sequências, eventos de webhook, campanhas, métricas, conversões, importações, pedidos passados e uso de IA. |
| `0005_hardening.sql` | Endurecimento de regras (gatilhos e políticas) e tabela de rascunhos de reativação. |
| `0006_security_review.sql` | Correções da revisão de segurança: exclusões bloqueadas pela API, caminhos de arquivo, conexões, arte, margem, descadastro, convites e fila. |
| `0007_art_quote_version.sql` | Aprovação de arte ligada à versão publicada do orçamento. |
| `0008_wallet_block_off.sql` | Redefine `is_company_protected`: bloqueio de conta protegida desligado por decisão do dono. |
| `0009_event_approach_text.sql` | Texto de abordagem por feira (coluna em `events`). |
| `0010_signals.sql` | Tabela de sinais de oportunidade. |
| `0011_agents.sql` | Agentes: configuração, tarefas, execuções, ferramentas, memória, aprovações, conversas do Radar IA, orçamento de IA e pausa geral. |
| `0012_intelligence.sql` | Radar de inteligência: fontes, calendário, concorrência, evidências de contato, supressões; campos novos em empresas e contatos. |
| `0013_commercial.sql` | Score de lead, cadências, abordagens, base de conhecimento e qualificação. |
| `0014_marketing_studio.sql` | Canais, atribuição (`touchpoints`), mídia, autorizações de anúncio e estúdio criativo. |
| `0015_growth.sql` | Catálogo comercial, kits, parceiros, compras públicas, retenção, experimentos e relatórios do diretor. |
| `0016_cadence_one_open.sql` | Uma cadência aberta por oportunidade (índice único). Falha se já houver duplicidade. |
| `0017_quote_floor.sql` | Piso de margem e prazo pedido nos custos da versão da cotação. |
| `0018_studio_indexes.sql` | Índices da biblioteca do estúdio. |
| `0019_guard_authorship.sql` | Autoria de aprovação de peça criativa e de verificação de edital protegida no banco. |
| `0020_tighten_permissions.sql` | Permissões mais restritas. |
| `0021_research_runs.sql` | Registro das pesquisas na web (cota diária e histórico). |
| `0025_studio_video_mime.sql` | Aceita `video/mp4` no bucket `private-files`. Não aplicada. |
| `0060` a `0064` | Publicação social e avaliações, etapas e destinos, escrita no Google, margem por produto e origem dos valores do orçamento. **Não aplicadas.** Detalhes em `docs/radar-4.0/MIGRACOES.md`. |
| `0065_remove_cut_modules.sql` | Remove 33 tabelas e 3 funções órfãs dos módulos cortados em 28/12/2026. **Escrita, não aplicada.** Antes de aplicar, reconferir a contagem de linhas e corrigir `tests/ui/seed.ts` (ver `docs/radar-4.0/CONTINUACAO.md`). |

**Estado das migrações (28/12/2026):**

- 0001 a 0007: registradas como aplicadas no projeto Supabase em 20/12/2026. Esta documentação não tem acesso ao Supabase e não reconferiu isso.
- 0008 a 0010: estado no Supabase não confirmado.
- 0011 a 0019: aplicadas em 25/12/2026.
- 0020: aplicada em 26/12/2026 (permissões).
- 0021: aplicada em 26/12/2026 a pedido do dono, sem backup verificado.
- 0025: criada no `radar-2.2`, **não aplicada**. Não existem 0022 a 0024.
- 0060 a 0065: **não aplicadas**. Só são aplicadas a pedido do dono.
- Ordem e verificações em `docs/radar-2.0/OPERACAO.md`, seção 4.
- Não há migração de desfazer no repositório. A reversão está em `docs/radar-2.0/OPERACAO.md`, seção 5.

## Comandos

| Comando | O que faz |
|---|---|
| `npm run dev` | Servidor de desenvolvimento do Next.js. |
| `npm run build` | Build de produção (`next build`). |
| `npm start` | Sobe o build gerado (`next start`). |
| `npm run worker` | Processo do worker (`tsx --env-file=.env.local src/worker/index.ts`). Roda em loop, a cada 30 s. Com `npm run worker -- --once`, executa um único ciclo. |
| `npm run bootstrap -- --owner <email>` | Cria a operação Ageu Brindes (se não existir) e, com `--owner`, gera o link de convite do proprietário. Ver a seção abaixo. |
| `npm test` | Testes unitários com Vitest (`tests/**/*.test.ts`). |
| `npm run typecheck` | `next typegen` seguido de `tsc --noEmit`. |
| `npm run lint` | ESLint. |

O CI (`.github/workflows/ci.yml`) roda lint, typecheck, testes e build com valores fictícios em push e pull request.

## Primeiro acesso do proprietário

Fluxo previsto pelo código:

1. `npm run bootstrap -- --owner <email>` (com `.env.local` configurado).
2. O script cria a organização e a operação de slug `geobrindes`, as etapas padrão do funil e o parceiro "Print Show". Esses valores estão fixos em `scripts/bootstrap.ts`. Se a operação já existir, esta etapa é pulada.

3. O comando imprime um link `/convite/[token]`, válido por 7 dias. Abra-o e defina a senha. Nenhum e-mail é enviado pelo script.

No Supabase (Authentication > URL Configuration), libere `${NEXT_PUBLIC_APP_URL}/convite/*/confirmar` e mantenha a confirmação de e-mail ativa. Este fluxo ainda não foi testado ao vivo. A recuperação de senha está em `/senha` (envio do e-mail não testado ao vivo).

Depois do acesso, o proprietário convida a equipe por `/configuracoes/equipe`.

## Estrutura resumida

- `src/app`: rotas (App Router). Telas internas em `src/app/(app)`; acesso em `login`, `convite`, `senha`, `sem-acesso` e `operacoes`; APIs em `src/app/api`. As rotas públicas `s`, `p` e `arte` saíram no corte de 28/12/2026.
- `src/modules`: regras de domínio, 26 diretórios por assunto (`ls src/modules`). A lista de 2.0 em `docs/radar-2.0/ARQUITETURA.md`, seção 6, está desatualizada.
- `src/worker/index.ts`: processo de jobs e agendador.
- `src/lib`: autenticação, papéis, clientes Supabase, criptografia, jobs e variáveis de ambiente.
- `supabase/migrations`: schema, RLS e gatilhos (0001 a 0065; ver a tabela de migrações acima).
- `scripts/bootstrap.ts`: criação da operação e primeiro convite. `scripts/e2e.ts` (com `scripts/e2e-modules.ts`) grava no Supabase de `.env.local`, só com dados descartáveis; cobre os cenários `radar` e `campanhas`. `e2e-flow` e `e2e-security` foram apagados no corte (ver `docs/radar-4.0/CONTINUACAO.md`).
- `tests`: testes com Vitest. O banco é testado em PGlite. `tests/ui` é o verificador de telas (`npm run test:ui`). Não há mais `tests/e2e/`.
- `docs`: documentação de operação, requisitos, anúncios, integrações e contratos entre frentes; `docs/radar-2.0/` tem a documentação do Radar 2.0.

## Documentação relacionada

- `docs/radar-2.0/`: arquitetura, agentes, integrações, segurança, operação (publicação e rollback), homologação, roteiro e inventário do Radar 2.0.
- `docs/operacao.md`: worker, observabilidade, reprocessamento, exportação, backup, publicação, canais e autorizações. Anterior ao 2.0; a seção de reivindicação de jobs está desatualizada (ver `docs/radar-2.0/OPERACAO.md`, seção 3).
- `docs/matriz-requisitos.md`: requisitos com rota, estados, evidência e status.
- `docs/anuncios.md`: regras de anúncios e conversões, com o que está confirmado e o que não está.
- `docs/integracoes.md`: conferência das APIs de Google, Meta e WhatsApp.
- `docs/contratos.md`: convenções entre as partes do código.
