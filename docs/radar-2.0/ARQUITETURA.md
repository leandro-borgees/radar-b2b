# Arquitetura do Radar B2B 2.0

> **Atualização 26/12/2026:** documento histórico, com trechos superados. Há 21 migrações (0001–0021, aplicadas) e módulos novos (health, privacy).

Estado em 25/12/2026, branch `radar-2.0`. Este documento descreve o código como está. Não é promessa de funcionamento em produção: o estado de cada fase está em `HOMOLOGACAO.md`, e as pendências em `ROADMAP.md`.

Documentos relacionados: `AGENTES.md` (agentes de IA e aprovações), `INTEGRACOES.md` (provedores externos), `SEGURANCA.md` (isolamento, travas e riscos), `OPERACAO.md` (ordem de publicação, rollback, worker), `HOMOLOGACAO.md` (matrizes das 12 fases e dos 15 roteiros), `INVENTARIO.md` (antes e depois), `CONTRATOS.md` (regras entre as frentes de desenvolvimento).

## 1. Visão geral

O Radar B2B é uma aplicação web multiempresa. Cada **operação** é um workspace (`workspaces`), vinculado a uma organização (`organizations`). Os dados de uma operação ficam isolados por `workspace_id` e por RLS no Postgres (ver `SEGURANCA.md`).

A operação inicial é a Ageu Brindes, criada por `scripts/bootstrap.ts` com slug `geobrindes`. O código é genérico: nada no modelo depende de a operação ser a Ageu, exceto os valores semeados pelo bootstrap (etapas padrão do funil e o parceiro "Print Show").

## 2. Stack (conferida em `package.json` e `Dockerfile`)

| Item | Versão ou detalhe |
|---|---|
| Framework | Next.js 16.5.3 (App Router), React 19.3.1 |
| Linguagem | TypeScript; validação com Zod 4 |
| Banco, Auth e Storage | Supabase: Postgres com RLS, `@supabase/ssr` 0.12.7, `@supabase/supabase-js` ^2.120.1 |
| IA | `@anthropic-ai/sdk` ^1.25.0 (Claude) e API Responses da OpenAI (chamada HTTP direta) |
| Estilo | Tailwind CSS 4.3.3 |
| Testes | Vitest 5.1.2 com PGlite (Postgres em memória) para o banco |
| Imagem de contêiner | `node:24-slim` (`Dockerfile`) |
| Hospedagem | Vercel (cron `* * * * *` em `vercel.json`) ou VPS com Docker e Caddy (`deploy/`) |

O `AGENTS.md` da raiz avisa que a versão do Next tem diferenças em relação ao treinamento. Antes de codificar qualquer uso de API do Next, consulte `node_modules/next/dist/docs/`.

## 3. Organização do código

| Pasta | Conteúdo |
|---|---|
| `src/app` | Rotas (App Router): 101 `page.tsx`, 24 `route.ts` e 43 arquivos `actions.ts` (server actions). Telas internas em `src/app/(app)`; páginas públicas em `src/app/s`, `src/app/p`, `src/app/arte`; APIs e webhooks em `src/app/api`. |
| `src/modules` | Regras de domínio, 28 módulos (lista na seção 6). Funções puras têm teste sem banco; fluxos com banco têm teste em PGlite. |
| `src/lib` | `auth.ts` (`requireContext`), `roles.ts` (papéis e menu), `env.ts`, `crypto.ts` (AES-256-GCM), `jobs.ts` (fila), `flash.ts`, `supabase/` (clientes `server`, `admin`). |
| `src/worker` | `tick.ts` (um ciclo: agenda e executa jobs) e `index.ts` (laço de 30 s ou `--once`). |
| `src/proxy.ts` | Proxy do Next: sessão Supabase nas rotas internas; sai antes para o site público e domínio próprio (`src/modules/site/proxy`). |
| `supabase/migrations` | 19 migrações, `0001` a `0019`. `supabase/pending/` está vazio. |
| `scripts` | `bootstrap.ts` (cria a operação e o convite do proprietário) e os scripts `e2e*.ts` (validação contra um Supabase real; ver `OPERACAO.md`). |
| `tests` | 44 arquivos de teste (43 em `tests/` e `tests/e2e/roteiros.test.ts`). |
| `deploy` | `docker-compose.yml` (app, worker e Caddy) e `Caddyfile`. |

Padrão de uma tela ou action (`CONTRATOS.md`): `requireContext(roles)` resolve usuário, operação e papel no servidor; leituras comuns usam o cliente com sessão (RLS); escritas do servidor usam `adminClient()` sempre filtrando por `workspace_id`; o resultado volta por `done`/`fail` e `<Flash>`.

## 4. Papéis

Definidos em `src/lib/roles.ts`: `owner` (proprietário), `commercial_manager` (gestão comercial), `sales` (vendedor/atendente), `media` (mídia), `production` (produção), `finance` (financeiro) e `partner` (parceiro fabricante). `COMMERCIAL` = proprietário, gestão e vendedor. O menu (`NAV_GROUPS`) define quais papéis veem cada rota. A autorização real está nas policies RLS e nos `requireContext`, não só no menu.

## 5. Dados

Migrações 0001 a 0010 criaram o núcleo (tenancy, CRM, vendas e produção, canais, endurecimento, arte, carteira, eventos, sinais). As migrações 0011 a 0019 são o Radar 2.0 e precisam ser aplicadas antes do código novo (ver `OPERACAO.md`).

Tabelas adicionadas pelas migrações 0011 a 0015:

| Migração | Tabelas e funções principais |
|---|---|
| 0011 agentes | `radar_settings` (objetivos, ICP, zonas, metas, orçamento de IA, `automations_paused`), `agent_configs`, `agent_tasks`, `agent_runs`, `tool_calls`, `agent_memory`, `approvals`, `assistant_messages`. Funções `decide_approval`, `revoke_approvals`, `consume_approval`, `claim_agent_task`, `reserve_ai_tokens`. Colunas de custo em `ai_usage`. |
| 0012 inteligência | `signal_sources`, `calendar_events`, `competitors`, `competitor_observations`, `contact_evidence`, `suppressions`. Amplia os valores aceitos em `signals.kind` e `signals.status`. Colunas novas em `companies` (segmento, CNAE, zona, `enrichment_status`, `dossier`) e `contacts` (tipo, departamento). |
| 0013 comercial | Colunas de score em `opportunities`; `cadences`, `cadence_enrollments` (com índice único de uma cadência aberta por oportunidade na 0016), `outreach_messages`, `knowledge_entries`, `lead_qualifications`. Coluna `kind` em `tasks`. |
| 0014 canais e estúdio | `channel_configs`, `touchpoints` (atribuição), `ad_search_terms`, `ad_authorizations`, `ad_recommendations`, `creative_briefs`, `creative_assets`. Coluna `intent` em `landing_pages`. |
| 0015 crescimento | `product_commercials` (custo, faixas de preço, prazos), `kits`, `partnerships`, `partnership_referrals`, `public_tenders`, `retention_actions`, `experiments`, `experiment_assignments`, `strategy_changes`, `director_reports`. |
| 0016 a 0019 | Índice único de cadência aberta; piso de margem e prazo em `quote_version_costs`; índices do estúdio; guardas de autoria de aprovação e verificação (`guard_creative_authorship`, `guard_tender_authorship`). |

A descrição completa de cada migração está em `README.md`. Não há migração de desfazer no repositório; a reversão é tratada em `OPERACAO.md`.

## 6. Módulos

| Módulo | Responsabilidade | Fase |
|---|---|---|
| `agents` | Runtime dos agentes sobre a fila, registro dos 13 agentes, aprovações, executores `director` e `quality` | 1 |
| `ai` | Provedores (Claude ou OpenAI), roteamento de modelo por nível, cliente com saída JSON, orçamento mensal | 1 |
| `assistant` | Radar IA: conversa com fatos da operação, propostas confirmadas (criar tarefa, cadastrar empresa, rodar agente) | 1 |
| `intel` | Calendário 2027, varredura de fontes, agentes `market` e `research` | 2 |
| `signals` | Sinais, fontes, coleta de contratações abertas no PNCP, revisão de fatos por IA | 2 |
| `radar` | Coleta de fontes permitidas (robots, limites, bloqueio de rede interna), registro em `source_runs` | 2 |
| `prospecting` | CNPJ (inclusive alfanumérico), busca de empresas por município (IBGE) e base pública (Minha Receita) | 3 |
| `contacts` | Contatos do site da empresa, validação, supressão, agente `enrichment` (uma empresa por tarefa) | 3 |
| `companies` | Dossiê comercial por regras, só com o que está gravado | 3 |
| `crm` | Serviço de oportunidades e etapas, triagem, fila de contato, abordagens por contexto | 4 |
| `scoring` | Lead score 0 a 100, classes A/B/C, SLA de inbound | 4 |
| `cadence` | Cadências padrão (D0, D3, D7, D12 na prospecção), elegibilidade por canal; o avanço cria tarefas e rascunhos, nunca envia | 5 |
| `attendance` | Qualificação de lead inbound pelo agente `attendance` (uma tarefa por lead) | 6 |
| `whatsapp` | Conexão, webhook assinado, envio (simula sem `ALLOW_LIVE_SEND`), sequências, automações, modelos | 6 |
| `marketing` | Canais, atribuição (`touchpoints`), relatórios, agente `traffic` (só recomenda) | 7 |
| `ads` | Contas, campanhas, autorizações, executor de mudanças (sem adaptador de API), leads de anúncios, conversões | 7 |
| `studio` | Briefings, rascunhos de peças, verificação de alegações, imagem paga com aprovação | 8 |
| `sales` | Preço, margem, cotação e versões, arte | 9 |
| `kits` | Kits por ocasião e faixa de orçamento, leitura do catálogo comercial | 9 |
| `site` | Site público, domínio próprio, páginas, cotação pública, envio direto de arquivos | 9 |
| `production` | Ordens de produção e financeiro | 9 |
| `partnerships` | Classificação de parceiros por regras (CNAE e palavras), agente `partners` | 10 |
| `tenders` | Editais do PNCP, elegibilidade, agente `tenders` | 10 |
| `retention` | Pós-venda, recompra e recuperação, agente `retention` | 11 |
| `reactivation` | Reativação a partir de pedidos anteriores; não registra jobs (ver `reactivation/jobs.ts`) | 11 |
| `learning` | Experimentos, estatística, relatórios do diretor, sugestões de ajuste, agente `analyst` | 12 |
| `reports` | Exportação CSV com proteção contra fórmulas em planilhas | 12 |
| `maintenance` | Limpeza de arquivos órfãos e reprocessamento | transversal |
| `ai` (`service.ts`) | Ponto de entrada da IA para as telas (`aiDeps`, `assist`) | transversal |

## 7. Processamento em segundo plano

Há uma única fila, a tabela `jobs`, com `claim_jobs(batch)` como RPC. Cada job tem `dedupe_key` (um job com a mesma chave não é criado de novo), `attempts` e `max_attempts` (padrão 5). Falha volta a `pending` com espera de `30 · 2^(tentativa-1)` segundos, limitada a 3600 s. Job preso em `running` há mais de 10 minutos é reivindicado de novo.

O mesmo ciclo (`src/worker/tick.ts`) roda de duas formas:

- **Vercel**: `/api/cron`, chamado pelo cron de `vercel.json` com `Authorization: Bearer <CRON_SECRET>`. Executa `tick(240_000)`. Sem `CRON_SECRET`, responde 401 a tudo.
- **VPS**: contêiner `worker` com `npm run worker` (laço de 30 s).

Os agentes usam a mesma fila (`agent.run`), com tabelas próprias. Ver `AGENTES.md`.

## 8. Fluxos principais

- **Entrada de lead pelo site**: `POST /api/public/quote` valida anti-abuso, cria o pedido, a oportunidade e o toque de atribuição (`touchpoints`). Depende da migração 0014.
- **Entrada de lead por anúncio**: webhooks `meta-leads` e `google-leads/[connection]`, com idempotência em `webhook_events`. Depende da 0014.
- **Mover oportunidade para ganho ou perda**: além da etapa, encerra sequências e inscrições de cadência (`stopEnrollments`). Depende da 0013.
- **Coleta de fontes e PNCP**: jobs `radar.collect` e `signals.pncp`, enfileirados pelo agendador.
- **Cotação e proposta pública**: link com token guardado como hash e validade (`proposal_links`); decisão do cliente por `respond_proposal`.

## 9. O que esta arquitetura não tem

- Nenhum serviço de e-mail transacional ou de envio de e-mail comercial. Nenhuma função do código envia e-mail.
- Nenhum adaptador de API de anúncios para alterar campanhas publicadas (`src/modules/ads/executor.ts`, mensagem `NO_ADAPTER`).
- Nenhum conector de vídeo. O tipo "Vídeo" existe no estúdio, mas não há chamada a provedor.
- Nenhum endpoint de saúde, métricas ou alertas. Observabilidade é log JSON em stdout/stderr e as tabelas `jobs`, `agent_runs`, `tool_calls` e `ai_usage`.
- Nenhum job de expurgo ou anonimização de dados pessoais (busca em `src` e `supabase` sem resultado).
