# Matriz de requisitos

Levantamento feito pela leitura do código, das migrações e dos documentos do repositório, em 20/12/2026.

**Legenda de status:**

- **Implementado**: o código existe e a regra principal aparece na implementação. Não significa que foi testado ao vivo.
- **Parcial**: parte do requisito existe, ou depende de algo ainda não aplicado ou não confirmado.
- **Não implementado**: não há código para o requisito.
- **Não verificado**: depende de provedor externo, de banco em produção, de navegador ou de rede real. Nada disso foi testado nesta rodada.

**Evidência:** caminhos em `src/`, `supabase/migrations/`, `tests/` e `docs/`. "Teste" indica o arquivo de teste unitário que cobre a regra. A cobertura foi inferida pelos nomes dos casos de teste. Não há testes de ponta a ponta nem de navegador.

**Verificação executada nesta rodada:** `npm test` (Vitest, 11 arquivos, 138 testes, todos passaram) e `npm run lint` (ESLint, sem apontamentos). `npm run typecheck` e `npm run build` não foram executados.

## Acesso e operação

| Requisito | Rota / ação | Estados | Evidência | Status |
|---|---|---|---|---|
| Entrar com e-mail e senha | `/login` (`signIn`) | entrou / e-mail ou senha inválidos | `src/app/login/actions.ts`, `src/app/login/page.tsx` | Implementado. Não verificado ao vivo. |
| Acesso limitado à operação e ao papel | `requireContext` em páginas e ações; RLS por `has_role` | com vínculo / sem vínculo (`/sem-acesso`) / papel sem permissão (404) | `src/lib/auth.ts`, `src/lib/roles.ts`, `supabase/migrations/0001_tenancy.sql` | Implementado no código. RLS não verificado no banco. |
| Troca de operação pelo usuário | `switchWorkspace` | operação escolhida entre os vínculos do usuário | `src/app/login/actions.ts`, `src/lib/auth.ts` | Implementado. |
| Convite de equipe com validade e uso único | `/configuracoes/equipe` (criação); `/convite/[token]` (aceite) | válido / expirado / revogado / já usado / e-mail diferente / conta sem confirmação | `src/app/convite/[token]/actions.ts`, `src/app/convite/[token]/page.tsx`, `src/modules/crm/invite.ts`; teste `tests/crm.test.ts` ("expira e revoga") | Implementado. Envio de e-mail depende do Supabase: não verificado. |
| Primeiro acesso do proprietário: criar operação | `npm run bootstrap` | operação criada / já existia | `scripts/bootstrap.ts` | Implementado. Não executado nesta rodada. |
| Primeiro acesso do proprietário: vínculo como proprietário | `npm run bootstrap -- --owner <email>` | convite enviado e vínculo `owner` gravado / e-mail já existente (falha antes do vínculo) | `scripts/bootstrap.ts` | Parcial. Depende do convite do Supabase (não verificado). |
| Definir senha pelo convite do proprietário | nenhuma rota | — | busca em `src` sem uso de `access_token`, `type=invite`, `updateUser`; `src/app/login/page.tsx` só entra com senha | **Não verificado (link de convite em scripts/bootstrap.ts).** Lacuna declarada no README. |
| Recuperação de senha | nenhuma rota | — | sem `resetPasswordForEmail` | **Não implementado.** |
| Auditoria de ações | `/configuracoes/auditoria` | ação registrada / leitura só do proprietário | `supabase/migrations/0001_tenancy.sql` (`audit_log`, `audit_read`), `0002`, `0003`, `0004`; `src/modules/crm/server.ts` | Implementado. Gatilhos de 0002 a 0004 dependem da aplicação das migrações. |
| Limite de tentativas em convites | `/convite/[token]` (`hit_rate_limit`) | dentro do limite / "Muitas tentativas" | `src/app/convite/[token]/actions.ts`, `supabase/migrations/0001_tenancy.sql` | Implementado. |
| Configurações da operação (marca, regras comerciais, margem mínima) | `/configuracoes/operacao` (somente proprietário) | salvo / erro | `src/app/(app)/configuracoes/operacao/actions.ts` | Implementado. |
| Carteira, etapas do funil e parceiros | `/configuracoes/carteira`, `/configuracoes/etapas` | — | `src/app/(app)/configuracoes/carteira/`, `src/app/(app)/configuracoes/etapas/` | Implementado no código. Não verificado em navegador. |
| Worker e agendador | `npm run worker` | ciclo ok / job `done` / job com erro (`pending` com backoff) / `failed` ao esgotar tentativas | `src/worker/index.ts`, `src/lib/jobs.ts`, `supabase/migrations/0001_tenancy.sql` (`claim_jobs`) | Implementado. **Sem teste automatizado** do worker. Não verificado em execução contínua. |
| Reprocessamento de job `failed` | nenhuma tela ou comando | — | busca em `src` sem reenfileiramento | **Não implementado** na aplicação. Procedimento manual em `docs/operacao.md`. |
| Logs estruturados do worker | `stdout` / `stderr` | info / error com `final` | `src/worker/index.ts` | Parcial: logs existem; não há agregação, métricas nem alertas. |
| Backup do banco | — | — | nenhum mecanismo no repositório | **Não verificado.** Depende do plano do Supabase. |
| Rollback de migração | — | — | sem arquivos de desfazer em `supabase/migrations/` | **Não implementado.** Migrações são incrementais. |
| Publicação e hospedagem | — | — | sem configuração de deploy; `next.config.ts` mínimo | **Não verificado.** Ver `docs/operacao.md`. |
| Worker em processo separado com `.env.local` | `npm run worker` | roda com arquivo / falha sem arquivo | `package.json` (script `worker`) | Parcial: exige ajuste na publicação. |

## CRM, funil e empresas

| Requisito | Rota / ação | Estados | Evidência | Status |
|---|---|---|---|---|
| Cadastro e busca de empresas e contatos | `/empresas`, `/empresas/contatos`, `/empresas/[id]`, `/empresas/contatos/[id]` | — | `src/app/(app)/empresas/`, `src/modules/crm/service.ts`; teste `tests/crm.test.ts` ("normaliza empresa e contato") | Implementado. |
| Exportação CSV de empresas e contatos | `/empresas/exportar?tipo=empresas\|contatos` | exportado / falha (500) | `src/app/(app)/empresas/exportar/route.ts`; teste `tests/crm.test.ts` ("neutraliza fórmulas", "escapa aspas") | Implementado. Contatos incluem dados pessoais. |
| Contas protegidas e exceções | `protected_accounts`, `protection_exceptions` | protegida / exceção com justificativa | `supabase/migrations/0002_crm_radar.sql`; teste `tests/crm.test.ts` ("exige justificativa na exceção", "não cria prospecção de conta protegida") | Implementado. |
| Conta protegida só muda pela gestão | gatilho `guard_protected_company` | alteração bloqueada para vendedor | `supabase/migrations/0005_hardening.sql` | **Parcial**: depende da aplicação da 0005. |
| Funil com etapas e triagem | `/funil`, `/funil/[id]`, `/funil/triagem`, `/hoje` | etapas / triagem / ganho / perdido | `src/app/(app)/funil/`, `src/app/(app)/hoje/`; teste `tests/crm.test.ts` ("mantém o funil utilizável") | Implementado. |
| Primeira origem imutável e triagem só pela gestão | gatilho `guard_opportunity` | origem fixada / triagem liberada | `supabase/migrations/0005_hardening.sql` | **Parcial**: depende da 0005. |
| Anexos de oportunidade | `/funil/[id]/anexos/[anexoId]` | arquivo servido | `src/app/(app)/funil/[id]/anexos/[anexoId]/route.ts` | Implementado. Não verificado. |
| Atividades e tarefas | `opportunities`, `activities`, `tasks` | — | `supabase/migrations/0002_crm_radar.sql` | Implementado no schema. Interface não inspecionada em detalhe. |
| Fuso da operação em datas e horários | `src/lib/format.ts` | — | teste `tests/format.test.ts` ("respeita o fuso da operação"); teste `tests/crm.test.ts` ("converte horário da operação ida e volta") | Implementado. |

## Radar de eventos

| Requisito | Rota / ação | Estados | Evidência | Status |
|---|---|---|---|---|
| Cadastro de fontes de eventos | `/radar/fontes`, `/radar/fontes/[id]` | fonte ativa / desativada (`health`) / coleta permitida (`collection_allowed`) | `src/app/(app)/radar/fontes/`, `src/app/(app)/radar/actions.ts`; `supabase/migrations/0002_crm_radar.sql` | Implementado. |
| Coleta agendada das fontes | job `radar.collect` (agendador do radar) | pendente / executado / falhou | `src/modules/radar/jobs.ts`, `src/modules/radar/collect.ts` | Implementado. Coleta real não verificada. |
| Bloqueio de endereços privados e redirecionamentos perigosos | `src/modules/radar/net.ts` | bloqueado / permitido | teste `tests/radar.test.ts` ("bloqueia endereços privados", "revalida o destino do redirect", "recusa DNS que resolve para IP privado") | Implementado. |
| Respeito ao robots.txt | `src/modules/radar/robots.ts` | proibido (não coleta) / bloqueio definitivo / falha passageira | teste `tests/radar.test.ts` ("não coleta o que o robots proíbe") | Implementado. |
| Leitura de RSS/Atom, iCal, JSON e HTML | `src/modules/radar/parsers.ts` | lido / data impossível descartada | teste `tests/radar.test.ts` (RSS/Atom, iCal, JSON, HTML) | Implementado. |
| Importação de eventos por CSV | `/radar/importar` | importado / linha inválida | `src/app/(app)/radar/importar/`, `src/modules/radar/csv.ts`; teste `tests/radar.test.ts` ("importa CSV com ; aspas e BOM") | Implementado. |
| Casamento de empresas com eventos | `src/modules/radar/match.ts`; `/radar/revisoes` | casado / ambíguo (revisão) / divergente (não funde) | teste `tests/radar.test.ts` ("casa por documento, domínio, nome e alias", "manda o ambíguo para revisão") | Implementado. |
| Oportunidade e prazo de abordagem | `src/modules/radar/deadline.ts`; `/radar/eventos/[id]` | prazo calculado / dados faltantes | teste `tests/radar.test.ts` ("usa entrega desejada ou data do evento menos os prazos", "trata dados faltantes") | Implementado. |
| Pesquisa no radar | `/radar/pesquisa` | — | `src/app/(app)/radar/pesquisa/page.tsx` | Implementado. Não verificado. |
| Ingestão idempotente | `src/modules/radar/ingest.ts` | reprocessamento não duplica | comentário e código em `ingest.ts` | Implementado. Sem teste específico identificado. |

## WhatsApp

| Requisito | Rota / ação | Estados | Evidência | Status |
|---|---|---|---|---|
| Conexão com a Cloud API (manual) | `/whatsapp/conexao` (somente proprietário) | sem conexão / pendente / conectada / erro / desconectada | `src/app/(app)/whatsapp/conexao/page.tsx`, `src/app/(app)/whatsapp/actions.ts`, `src/modules/whatsapp/meta.ts` | **Parcial**: conexão funciona no código; Embedded Signup não está disponível. Não verificado com a Meta. |
| Verificação de saúde e inscrição de webhooks | `/whatsapp/conexao` ("Verificar saúde", "Inscrever webhooks") | verificada / erro | `src/app/(app)/whatsapp/actions.ts` (`subscribed_apps`) | Implementado. Não verificado com a Meta. |
| Webhook de entrada | `GET/POST /api/webhooks/whatsapp` | verificação 403 / assinatura inválida 401 / JSON inválido 400 / erro 500 (reentrega) / OK | `src/app/api/webhooks/whatsapp/route.ts`, `src/modules/whatsapp/webhook.ts`, `src/modules/whatsapp/inbound.ts`; teste `tests/whatsapp.test.ts` ("aceita só o HMAC do corpo bruto", "reentrega não duplica") | Implementado. Não verificado com a Meta. |
| Status de entrega sem regressão | `src/modules/whatsapp/inbound.ts` | sent / delivered / read / failed (sem regredir) | teste `tests/whatsapp.test.ts` ("não regride status") | Implementado. |
| Envio de mensagens | `/whatsapp/[id]` ("Enviar" ou "Simular envio") | simulado (sem `ALLOW_LIVE_SEND` ou sem conexão) / aceito / falhou / bloqueado / incerto | `src/modules/whatsapp/send.ts`; teste `tests/whatsapp.test.ts` ("simula por padrão, sem chamar a rede", "repetir o mesmo envio chama a API uma única vez", "falta de resposta não reenvia") | Implementado. Envio real **não verificado**. |
| Janela de atendimento e modelos | `src/modules/whatsapp/eligibility.ts`, `/whatsapp/modelos` | dentro da janela / fora (só modelo aprovado) | teste `tests/whatsapp.test.ts` ("janela e modelo") | Implementado no código. Regras da Meta não confirmadas em produção. |
| Marketing, carteira e negociação com permissão | `src/modules/whatsapp/eligibility.ts` | permitido / bloqueado por carteira ou descadastro | teste `tests/whatsapp.test.ts` ("marketing, carteira, negociação e descadastro") | Implementado. |
| Descadastro por "SAIR" ou "PARAR" | `src/modules/whatsapp/inbound.ts` | descadastrado / sequências encerradas | teste `tests/whatsapp.test.ts` ("SAIR e PARAR só como mensagem inteira", "PARAR descadastra e encerra sequências") | Implementado. |
| Descadastro só reativado pela gestão | gatilho `guard_opt_out` | reativação bloqueada para vendedor | `supabase/migrations/0005_hardening.sql` | **Parcial**: depende da 0005. |
| Envio agendado | `/whatsapp` com "Agendar para"; job `whatsapp_scheduled_send` | agendado / enviado / falhou / anexo não agendável | `src/app/(app)/whatsapp/actions.ts`, `src/modules/whatsapp/jobs.ts` | Implementado. Não verificado com a Meta. |
| Automações e sequências | `/whatsapp/automacoes`, job `whatsapp_sequence_step` | ativa / pausada / parada / concluída / oportunidade encerrada | `src/modules/whatsapp/sequences.ts`, `src/modules/whatsapp/jobs.ts`; teste `tests/whatsapp.test.ts` ("sequência é única e o passo repetido não duplica mensagem") | Implementado. Não verificado com envio real. |
| Anexo de mídia | `/whatsapp/media/[messageId]` | servido / sem permissão | `src/app/(app)/whatsapp/media/[messageId]/route.ts` | Implementado. Não verificado. |
| Clique para WhatsApp no site | `/api/public/whatsapp-click` | registrado | `src/app/api/public/whatsapp-click/route.ts` | Implementado. |

## Reativação de clientes

| Requisito | Rota / ação | Estados | Evidência | Status |
|---|---|---|---|---|
| Importação de pedidos anteriores (CSV) | `/reativacao/importar`, `/reativacao/importar/[id]` | importado / falhou (reprocessável) / linha inválida | `src/app/(app)/reativacao/importar/`, `src/modules/reactivation/import.ts`, `src/modules/reactivation/csv.ts`; teste `tests/reactivation.test.ts` | Implementado. |
| Leitura de CSV com BOM, Windows-1252 e campos com aspas | `src/modules/reactivation/csv.ts` | lido / arquivo inválido recusado | teste `tests/reactivation.test.ts` ("lê BOM", "aceita Windows-1252 e recusa arquivo inválido") | Implementado. |
| Mapeamento de colunas e opt-in | `src/modules/reactivation/mapping.ts` | colunas obrigatórias / ignorado | teste `tests/reactivation.test.ts` ("mapeia colunas e ignora opt-in", "exige colunas obrigatórias") | Implementado. |
| Fila de reativação e sugestão de data | `/reativacao`, `src/modules/reactivation/queue.ts` | sugerida por recorrência, evento e arte | teste `tests/reactivation.test.ts` ("sugere data por recorrência, evento e arte") | Implementado. |
| Bloqueio de protegidos e descadastrados | `src/modules/reactivation/service.ts` | bloqueado / permitido | teste `tests/reactivation.test.ts` ("bloqueia protegidos, descadastrados e sem permissão") | Implementado. |
| Rascunhos editáveis | `/reativacao/[id]`; tabela `reactivation_drafts` | rascunho salvo | `supabase/migrations/0005_hardening.sql` | **Parcial**: tabela só existe se a 0005 estiver aplicada. |
| Assistente de reativação | `/reativacao/assistente` | — | `src/app/(app)/reativacao/assistente/page.tsx` | Implementado no código. Não verificado. |
| Automação de envio de reativação | `src/modules/reactivation/automation.ts`; `src/modules/reactivation/jobs.ts` | — | `jobs.ts` é vazio (sem handler nem agendador) | **Não verificado.** O módulo de jobs não expõe execução. |

## Sites, páginas e domínio próprio

| Requisito | Rota / ação | Estados | Evidência | Status |
|---|---|---|---|---|
| Marca do site (nome, cor, logo, WhatsApp) | `/site` (`saveBrand`, somente proprietário) | salvo / cor ou WhatsApp inválidos | `src/app/(app)/site/actions.ts`; teste `tests/site.test.ts` ("guarda só chaves conhecidas e infere o canal") | Implementado. |
| Páginas do site | `/site/paginas/[id]`, `/s/[slug]/*`, `createPage`, `savePage` | rascunho / publicada (`published`) | `src/app/(app)/site/`, `src/app/s/[slug]/`; teste `tests/site.test.ts` ("valida contra o que está publicado") | Implementado. |
| Modelos de página | `src/modules/site/templates.ts` | modelo aplicado | `src/modules/site/templates.ts` | Implementado. |
| Domínio próprio cadastrado | `/site` (`addDomain`) | cadastrado / inválido | `src/app/(app)/site/actions.ts`; teste `tests/site.test.ts` ("normaliza e recusa hosts inválidos") | Implementado. |
| Verificação de domínio por TXT | `/site` ("Verificar DNS", `verifyDomain`) | pendente / verificado | `src/app/(app)/site/actions.ts`, `src/modules/site/hosts.ts`; teste `tests/site.test.ts` ("confere o TXT e reescreve o domínio próprio") | Implementado. **Não verificado com DNS real.** |
| Reescrita de domínio para o site | `src/modules/site/proxy.ts`, `src/proxy.ts` | domínio verificado → `/s/<slug>` / não verificado → fluxo normal | teste `tests/site.test.ts` | Implementado. Não verificado em produção. |
| Incorporação em outros sites | `setEmbed`; `frameAncestors` | permitido / bloqueado | teste `tests/site.test.ts` ("permite iframe só nos domínios liberados") | Implementado. |
| Gatilho que só o servidor grava a verificação | `guard_domain` (0005) | gravação pelo usuário bloqueada | `supabase/migrations/0005_hardening.sql` | **Parcial**: a aplicação já grava com `adminClient`; o gatilho depende da 0005. |
| Envio de formulário público do site, só do mesmo host | `src/modules/site/submit.ts`, `POST` com `Origin` | aceito / recusado (origem diferente) | teste `tests/site.test.ts` ("aceita POST apenas do mesmo host") | Implementado. |

## Cotações, propostas, artes e produção

| Requisito | Rota / ação | Estados | Evidência | Status |
|---|---|---|---|---|
| Catálogo de produtos | `/catalogo`, `/catalogo/[id]` | — | `src/app/(app)/catalogo/`; migração `0003_sales_production.sql` | Implementado. |
| Cotação pelo site | `/s/[slug]/cotar`, `/api/public/quote` | pedido recebido / registrado no CRM | `src/app/s/[slug]/cotar/page.tsx`, `src/app/api/public/quote/route.ts`, `src/modules/site/submit.ts` | Implementado. Não verificado em navegador. |
| Anexos da cotação | `src/modules/sales/files.ts` | aceito por tipo real do arquivo / recusado por tamanho ou tipo | teste `tests/sales.test.ts` ("decide o tipo pelos bytes", "limita tamanho e tipos permitidos") | Implementado. |
| Cotações com versões e margem | `/cotacoes`, `/cotacoes/[id]`, `src/modules/sales/pricing.ts` | rascunho / publicada / exige aprovação de margem | teste `tests/sales.test.ts` ("calcula total, margem em bps e exigência de aprovação", "trata total zero e desconto excessivo") | Implementado. |
| Versão publicada não muda; custos congelados | gatilhos `freeze_version`, `freeze_costs`, `guard_version` (0003) e `guard_margin` (0005) | alteração bloqueada | `supabase/migrations/0003_sales_production.sql`, `0005_hardening.sql` | Parcial: `freeze_version` e `guard_version` estão em 0003; `guard_margin` e `freeze_costs` dependem da 0005. |
| Margem abaixo do mínimo exige aprovação | regra em `pricing.ts`; gatilho `guard_margin` (0005) | aprovação necessária / registrada | teste `tests/sales.test.ts`; `0005_hardening.sql` | Implementado na aplicação. Proteção no banco depende da 0005. |
| Versão pública sem custo | `/p/[token]`, `/api/public/proposal` | proposta sem custo | teste `tests/sales.test.ts` ("não expõe custo na versão pública") | Implementado. |
| Proposta aprovada ou recusada pelo cliente | `/p/[token]`, `respond_proposal` | aprovada / recusada / com comentário | `supabase/migrations/0003_sales_production.sql`; `src/app/p/[token]/page.tsx` | Implementado. Não verificado em navegador. |
| Prazos da cotação | regra comercial (`commercial_rules`) | prazos somados | teste `tests/sales.test.ts` ("soma os prazos da regra comercial") | Implementado. |
| Artes e aprovação | `/artes`, `/artes/[quote]`, `/arte/[token]`, `/api/public/art` | arte enviada / aprovada / em ajuste | `src/app/(app)/artes/`, `src/app/arte/[token]/page.tsx`, `src/app/api/public/art/route.ts` | Implementado. Não verificado em navegador. |
| Arte visível ao parceiro | política `private_art_read` (0005) | leitura pelo parceiro | `supabase/migrations/0003_sales_production.sql`, `0005_hardening.sql` | **Parcial**: parte está na 0005. |
| Ordens de produção com parceiro | `/producao`, `/producao/[id]` | previsão / aprovado / produzido / recebido | teste `tests/production.test.ts` ("separa previsão, aprovado, produzido e recebido", "controla transições e cancelamento") | Implementado. |
| Parceiro não vê preço | `src/modules/production/flow.ts` | — | teste `tests/production.test.ts` ("não leva preço ao parceiro") | Implementado. |
| Parceiro não cancela ordem | gatilho `partner_no_cancel` (0005); regra `partner_guard` (0003) | cancelamento bloqueado | `supabase/migrations/0003_sales_production.sql`, `0005_hardening.sql` | Parcial: `partner_guard` em 0003; `partner_no_cancel` depende da 0005. |
| Financeiro por ordem | `/cotacoes/financeiro`, `src/modules/production/finance.ts` | lançamentos (estados não inspecionados em detalhe) | `src/modules/production/finance.ts`; `supabase/migrations/0003_sales_production.sql` (`finance_entries`) | Implementado. Não verificado. |
| Relatório de vendas e custos | `/relatorios`, `/relatorios/export` | CSV / sem atribuição / custo ausente | teste `tests/reports.test.ts` ("venda líquida e custo", "período conta pela data do ganho", "não calcula resultado após mídia se faltar custo", "pagina além de 1000 linhas") | Implementado. |

## Anúncios e conversões

| Requisito | Rota / ação | Estados | Evidência | Status |
|---|---|---|---|---|
| Conexão Google Ads (OAuth) | `/anuncios/conexoes`, `/api/oauth/google`, `/api/oauth/google/callback` | pendente / conectada / erro | `src/app/api/oauth/google/route.ts`, `src/app/api/oauth/google/callback/route.ts`, `src/app/api/oauth/shared.ts`, `src/modules/ads/connections.ts`; teste `tests/ads.test.ts` ("state precisa bater com cookie e workspace") | Implementado. **Não verificado com o Google.** |
| Conexão Instagram Ads (OAuth Meta) | `/anuncios/conexoes`, `/api/oauth/meta`, `/api/oauth/meta/callback` | pendente / conectada / erro | `src/app/api/oauth/meta/route.ts`, `src/app/api/oauth/meta/callback/route.ts`, `src/modules/ads/meta.ts` | Implementado. **Não verificado com a Meta.** |
| Criação de campanha Google (Busca) | `/anuncios/[id]` ("Criar na plataforma (pausada)" ou "Simular publicação") | rascunho / aprovada / simulação / criada pausada / erro | `src/modules/ads/publish.ts`, `src/modules/ads/google.ts`, `src/modules/ads/spec.ts`; teste `tests/ads.test.ts` ("monta operações pausadas, sem Display", "valida limites do anúncio e exige localização") | Implementado em simulação. **Publicação real não verificada.** |
| Criação de campanha Instagram | mesma tela | criada pausada / recusa de posicionamento / erro | `src/modules/ads/meta.ts`; teste `tests/ads.test.ts` ("aceita somente Instagram em feed, stories e reels", "recusa da Meta não acrescenta facebook", "não cria anúncio sem confirmar o posicionamento efetivo", "conjunto nasce pausado com verba em centavos") | Implementado. **Não verificado com a Meta.** Ver pendências em `docs/anuncios.md`. |
| Aprovação de verba pelo proprietário | `publishBlockers`, `approvalValid` (`src/modules/ads/gate.ts`) | aprovada / alterada (invalida) / aprovador não é mais proprietário | teste `tests/ads.test.ts` ("libera só com todas as condições") | Implementado na aplicação. Gatilho `guard_campaign_ads` (0005) **depende da 0005**. |
| Publicação só com flag e conexão | `src/modules/ads/gate.ts` | bloqueada com lista de motivos / simulação registrada | teste `tests/ads.test.ts` ("libera só com todas as condições") | Implementado. |
| Não publicar duas vezes | `publish.ts` (claim com hash e status) | "Outra ação alterou a campanha" / já publicada | `src/modules/ads/publish.ts`, `src/modules/ads/gate.ts` | Implementado. Não verificado sob concorrência. |
| Métricas de anúncios (API ou CSV) | `/anuncios/metricas`, job `ads.import` | importado / CSV não sobrescreve API / não atribuído | `src/modules/ads/import.ts`, `src/modules/ads/metrics.ts`; teste `tests/ads.test.ts` ("não duplica a mesma chave", "reconcilia a diferença entre campanha e anúncios", "lê CSV brasileiro") | Implementado. Não verificado com provedores. |
| Conversões offline (cotação qualificada e venda) | `src/modules/ads/conversions.ts`, `send.ts`, job `ads.conversion` | pendente / simulação / aceito / recusado / incerto (sem reenvio na Meta) / ignorado | teste `tests/ads.test.ts` ("enfileira uma vez, ignora etapa não atingida", "sem ALLOW_LIVE_CONVERSIONS não chama o provedor nem marca aceito", "tem event_id estável e janela por provedor") | Implementado. **Envio real não verificado.** |
| Payloads de conversão sem dados pessoais | `src/modules/ads/conversion-payloads.ts` | só identificador de clique | teste `tests/ads.test.ts` ("monta payloads sem dados pessoais", "escolhe o provedor pela origem com identificador") | Implementado. |
| Um evento de conversão por oportunidade e tipo | índice `conversion_events_one_per_kind` (0005) | duplicado bloqueado | `supabase/migrations/0005_hardening.sql` | **Parcial**: depende da 0005. |
| Campanha e conversão protegidas contra alteração pelo usuário | gatilhos `guard_campaign`, `guard_campaign_insert` (0004), `guard_campaign_ads` (0005) | ID externo e configuração efetiva só pelo servidor | `supabase/migrations/0004_channels.sql`, `0005_hardening.sql` | Parcial: 0004 tem os gatilhos base; `guard_campaign_ads` depende da 0005. |
| Histórico de alterações de campanha | `campaign_changes` | simulação / publicada / erro | `supabase/migrations/0004_channels.sql`; `src/modules/ads/publish.ts` | Implementado. |
| Gerar conteúdo de anúncio com IA | `src/modules/ai/` | com chave / sem chave / acima do limite mensal (não chama a rede) | teste `tests/ai.test.ts` ("sem chave ou acima do limite não chama a rede", "envia mascarado, sem armazenar, e registra o uso") | Implementado. **Não verificado com OpenAI.** |

## Testes, qualidade e entrega

| Requisito | Rota / ação | Estados | Evidência | Status |
|---|---|---|---|---|
| Suíte de testes unitários | `npm test` | 11 arquivos, 138 testes | `tests/*.test.ts`, `vitest.config.ts` | **Verificado nesta rodada**: todos passaram. |
| Lint | `npm run lint` | sem apontamentos | `eslint.config.mjs` | **Verificado nesta rodada**: sem saída de erro. |
| Verificação de tipos | `npm run typecheck` | — | `package.json` | **Não verificado**: não executado. |
| Build de produção | `npm run build` | — | `package.json` | **Não verificado**: não executado nesta rodada. |
| Testes de ponta a ponta (navegador) | — | — | nenhum arquivo de teste de navegador | **Não implementado.** |
| Verificação ao vivo com WhatsApp, Google, Meta, OpenAI e Supabase | — | — | `docs/anuncios.md` ("Nenhuma chamada real a Google ou Meta foi feita") | **Não verificado.** |

## Relatório curto

- **Implementado no código e coberto por testes unitários:** regras do radar (rede segura, robots, parsers, casamento), WhatsApp (assinatura, entrega sem regressão, simulação, cadência, descadastro), reativação (CSV, mapeamento, bloqueios), cotações (cálculo, margem, anexos), produção (fases, parceiro sem preço), site (CSV, hosts, domínio, incorporação), relatórios, CRM (CSV, convites, protegidos) e anúncios (gates de publicação, payloads, conversões). Os 138 testes passaram nesta rodada.
- **Lacunas reais:**
  - Não há tela nem rota para o proprietário definir a senha a partir do convite do bootstrap, e não há recuperação de senha. O comando `bootstrap --owner` envia o convite, mas nada no app consome esse link.
  - Não há reprocessamento de jobs na aplicação.
  - Não há backup nem rollback de migração no repositório.
  - Não há configuração de hospedagem; o worker depende de `.env.local` e de `tsx`.
  - Não há teste do worker, nem de navegador.
- **Banco (estado a confirmar):** o responsável informou que as migrações estão aplicadas. `docs/contratos.md` registra 0001 a 0004. O cabeçalho de `0005_hardening.sql` diz "NÃO APLICADO e não testado". Várias proteções desta matriz marcadas como "Parcial" dependem da 0005. Confirmar no banco antes de usar em produção.
- **Nada foi verificado ao vivo** com WhatsApp, Google Ads, Meta, OpenAI, DNS ou Supabase. Nenhuma publicação de anúncio ou envio de mensagem foi feito. As flags `ALLOW_LIVE_*` estão no padrão `false` no modelo de ambiente.
- **Pendências de provedor** estão em `docs/anuncios.md` (oito itens não confirmados) e em `docs/integracoes.md` (developer token do Google Ads, que a própria documentação do repositório marca como descontinuado em 09/09/2026).
