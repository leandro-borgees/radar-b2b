# Simplificação do Radar B2B — Plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remover do Radar B2B os módulos fora do escopo essencial (achar empresa com oportunidade → contato WhatsApp → orçamento → fechamento), simplificar `ads` para leitura de métrica e `intel` para tirar concorrência/calendário, e deixar pronta (não aplicada) a migração que apaga as tabelas correspondentes.

**Architecture:** Remoção em 3 fases: (1) desacoplar módulos essenciais dos módulos a cortar (algumas funções genéricas vazaram pra dentro de `site`, `quality`, `skills`, `retention`); (2) apagar módulo por módulo (código, rota, teste, menu, worker), em grupos sem acoplamento entre si, verificando com lint/typecheck/test a cada grupo; (3) escrever a migração 0065 de `DROP` (sem aplicar) e atualizar a documentação.

**Tech Stack:** Next.js 16 App Router, TypeScript, Supabase/Postgres (RLS), Vitest + PGlite.

**Spec:** `docs/superpowers/specs/2026-12-28-simplificacao-radar-design.md`

## Global Constraints

- Falha fechada; nenhum efeito externo sem a flag `ALLOW_LIVE_*` correspondente (não muda neste plano, só remoção de código).
- Próxima migração em sequência é a 0065; nunca reescrever as já aplicadas (0001–0064); não há rollback no repositório.
- Nenhum `DROP` roda em produção neste plano — só a migração é escrita. Aplicar é decisão separada e posterior do dono, com nova conferência de contagem zero na hora.
- Tabela nova teria entrada na matriz de RLS (`tests/rls-matrix.test.ts`) — aqui é o oposto: remover a entrada da tabela apagada dessa matriz é parte da Tarefa 10.
- Preservar CRLF nos arquivos que já usam esse fim de linha.
- Commits e documentação em português.

## Review Focus

- **Import órfão após apagar um módulo:** qualquer arquivo fora do módulo cortado que ainda importa `@/modules/<cortado>/...` quebra o build. Mitigado em cada tarefa por `npm run typecheck` rodado logo após a exclusão, antes do commit.
- **Job fantasma no worker:** `src/worker/tick.ts` registra o `jobs` de todo módulo cortado; se sobrar um registro, o worker crasha ao subir. Tratado na Tarefa 2 antes de qualquer exclusão de módulo.
- **Rota morta no menu:** item de menu apontando pra rota apagada quebra a navegação sem erro de build (é string, não import). Tratado na Tarefa 2 (remoção do item) junto com a exclusão da rota correspondente em cada tarefa de módulo.
- **Tabela com dado real na hora do `DROP`:** a contagem zero verificada nesta conversa (28/12/2026) pode não valer mais quando a migração 0065 for de fato aplicada. A Tarefa 10 escreve a migração, mas qualquer aplicação futura exige reconferir a contagem antes de rodar — isso fica registrado como aviso na própria migração (comentário SQL) e não é executado aqui.
- **Função genérica perdida junto com o módulo que a hospedava:** `site`, `quality`, `skills` e `retention` têm funções usadas por módulos que ficam (`sales`, `kits`, `materials`, `whatsapp`, `companies`). Tratado explicitamente na Tarefa 1, antes de qualquer exclusão.

---

## Fase 1 — Desacoplar antes de cortar

### Task 1: Extrair utilitários e remover pontas usadas por módulos que ficam

**Files:**
- Modify: `src/modules/sales/proposal-view.ts` (hoje importa `catalogUrl` de `@/modules/site/data`)
- Modify: `src/modules/kits/enrich.ts` (hoje importa `parseVariants` de `@/modules/site/form`)
- Modify: `src/modules/materials/capture.ts` (hoje importa `parseOrigin` de `@/modules/site/origin`)
- Modify: `src/modules/materials/service.ts` (hoje importa `preflightContent`/`qualitySummary` de `@/modules/quality/preflight`, `amountsIn`/`checkContent` de `@/modules/quality/rules`, `toSlug` de `@/modules/site/form`)
- Modify: `src/modules/whatsapp/jobs.ts` (hoje importa `noteResponse` de `@/modules/attendance/response`, `EXHAUSTED`/`REFUSED` de `@/modules/quality/preflight`)
- Modify: `src/modules/whatsapp/send.ts` (hoje importa `preflight` de `@/modules/quality/preflight`, `messageReview` de `@/modules/quality/semantic`)
- Modify: `src/modules/sales/proposal-skill.ts` (hoje importa `activeSkill`/`requestRun` de `@/modules/skills/active` e `@/modules/skills/service`)
- Modify: `src/modules/companies/memory.ts` (hoje importa `matchImported` de `@/modules/retention/rules`, `taskKey` de `@/modules/retention/followup`)
- Modify: `src/modules/ai/evals.ts` (hoje importa de `@/modules/studio/rules`)
- Modify: `src/modules/ai/service.ts` (hoje importa `promptGuidance` de `@/modules/learning/texts`)
- Create: `src/lib/catalog-url.ts` (ou outro destino de sua escolha dentro de `src/lib` — é o novo lar de `catalogUrl`, `parseVariants`, `parseOrigin`, `toSlug`, hoje em `site/data.ts`, `site/form.ts`, `site/origin.ts`)
- Keep (trimmed): `src/modules/quality/preflight.ts`, `src/modules/quality/semantic.ts`, `src/modules/quality/rules.ts` — ficam; `src/modules/quality/media.ts`, `piece.ts`, `post-execution.ts`, `reviewer.ts` saem na Tarefa 4 (são só do estúdio)
- Test: `tests/quality.test.ts` (conferir que os testes de `preflight`/`semantic`/`rules` continuam passando isolados dos que saem)

**Interfaces:**
- Produz: `catalogUrl(brand: Brand): string`, `parseVariants(input: unknown): ...`, `parseOrigin(input: unknown): ...`, `toSlug(input: string): string` — mesmas assinaturas de hoje, só mudando de arquivo. Tarefas seguintes (6, 8) assumem que `site` e `skills` e `retention` e `studio` não têm mais nenhum import de fora deles mesmos.

- [ ] **Step 1: Mapear o uso exato de cada função listada acima**

Rode, pra cada símbolo (`catalogUrl`, `parseVariants`, `parseOrigin`, `toSlug`, `activeSkill`, `requestRun`, `matchImported`, `taskKey`, `preflightContent`, `qualitySummary`, `amountsIn`, `checkContent`, `preflight`, `messageReview`, `noteResponse`, `EXHAUSTED`, `REFUSED`, `promptGuidance`, itens de `studio/rules`):

```bash
grep -rn "<símbolo>" src/
```

Confirme que a lista de arquivos batem com a mapeada acima (pode haver mais um ou dois lugares não vistos nesta checagem).

- [ ] **Step 2: Mover `catalogUrl`, `parseVariants`, `parseOrigin`, `toSlug` pra `src/lib/`**

Copiar o corpo das quatro funções pra um novo arquivo em `src/lib` (um arquivo ou vários, sua escolha), atualizar os 4 imports em `sales/proposal-view.ts`, `kits/enrich.ts`, `materials/capture.ts`, `materials/service.ts` pro novo caminho. Remover as funções de `site/data.ts`, `site/form.ts`, `site/origin.ts` (o resto desses arquivos some na Tarefa 6).

- [ ] **Step 3: Remover a dependência de `skills` em `sales/proposal-skill.ts`**

O fluxo de proposta perde o desvio pra skill delegada (`activeSkill`/`requestRun`); mantém só o caminho manual de geração de proposta que já existe no mesmo arquivo. Apagar o branch condicional e os dois imports.

- [ ] **Step 4: Remover a dependência de `retention` em `companies/memory.ts`**

`matchImported`/`taskKey` alimentavam a criação de tarefa de reativação a partir de pedido importado — essa função sai junto (é a ponta de `reactivation`/`retention` que vazou pra `companies`). Apagar a lógica que os usa e os dois imports; conferir com o teste de `companies` que nada mais depende dela.

- [ ] **Step 5: Remover a dependência de `studio` em `ai/evals.ts`**

Apagar o caso de avaliação de copy de anúncio (usa `COPY_SYSTEM`/`verify`/`Brief`/`Facts` de `studio/rules`) e o import; os demais casos de `evals.ts` ficam.

- [ ] **Step 6: Dar um fallback a `promptGuidance` em `ai/service.ts` sem `learning`**

Hoje `promptGuidance` vem de `learning/texts` (orientação editável por operação). Sem `learning`, usar texto-padrão fixo no próprio `ai/service.ts` (equivalente ao que `learning/texts` devolvia quando não havia orientação customizada — conferir o valor-padrão atual antes de fixar).

- [ ] **Step 7: Rodar typecheck**

Run: `npm run typecheck`
Expected: PASS (nenhum import quebrado pelos passos acima; os módulos `site`, `quality`, `skills`, `retention`, `studio`, `learning` continuam existindo inteiros nesta tarefa, só perderam quem os chamava de fora)

- [ ] **Step 8: Rodar testes afetados**

Run: `npm test -- companies sales kits materials whatsapp ai quality`
Expected: PASS

- [ ] **Step 9: Commit**

```bash
git add -A
git commit -m "refactor: desacopla sales/kits/materials/whatsapp/companies/ai dos módulos a remover"
```

---

## Fase 2 — Remover worker e menu

### Task 2: Tirar os módulos cortados do worker e do menu

**Files:**
- Modify: `src/worker/tick.ts:4-28` (remover imports e registros de `director`, `attendance`, `studio`, `partnerships`, `tenders`, `retention`, `seasonal`, `learning`, `connectors`, `meetings`, `reactivation`, `processes`)
- Modify: `src/lib/roles.ts:15-58` (remover os itens de menu: `/comando`, `/calendario`, `/concorrencia`, `/licitacoes`, `/reunioes`, `/parceiros`, `/estudio`, `/site`, `/reativacao`, `/skills`, `/processos`, `/resultados`)
- Test: `tests/rls-matrix.test.ts` (não editar ainda — só confirmar que continua passando; a edição definitiva é a Tarefa 10, depois do `DROP` escrito)

**Interfaces:**
- Consome: nenhuma interface nova; é remoção de linhas existentes.
- Produz: `tick.ts` e `roles.ts` sem nenhuma referência aos módulos cortados. Tarefas 3–9 assumem que apagar o código desses módulos não derruba mais o worker nem o menu.

- [ ] **Step 1: Remover do worker**

Apagar as linhas de import e de registro no array/objeto de jobs de `tick.ts` para: `director`, `attendance`, `studio`, `partnerships`, `tenders`, `retention`, `seasonal`, `learning`, `connectors`, `meetings`, `reactivation`, `processes`. `attendance` é o único que também é módulo "core-adjacente" (ligado a `cadence`/`whatsapp`) — conferir na Tarefa 5 se algo além do job precisa ficar.

- [ ] **Step 2: Remover do menu**

Apagar as entradas listadas de `roles.ts`. Conferir que nenhum grupo de menu fica vazio (se um `label` de seção perder todos os `items`, remover a seção também).

- [ ] **Step 3: Typecheck**

Run: `npm run typecheck`
Expected: FAIL com erros de import não usado ou módulo inexistente só se algo além do listado também referenciar esses módulos em `tick.ts`/`roles.ts` — se passar limpo, ok também (as remoções acima não usam tipos externos).

- [ ] **Step 4: Rodar o worker uma vez em modo seco**

Run: `npm run worker -- --once`
Expected: não usa `.env.local` de produção sem seu pedido — rodar isso é responsabilidade de quem executa, com ambiente de teste; se não houver ambiente disponível, pular este step e confiar no typecheck + nos testes de `tests/db-harness.ts`.

- [ ] **Step 5: Commit**

```bash
git add src/worker/tick.ts src/lib/roles.ts
git commit -m "chore: remove módulos cortados do worker e do menu"
```

---

## Fase 3 — Remover módulo por módulo (grupos sem acoplamento entre si)

### Task 3: Desacoplamento completo (2ª rodada) — tudo que a Tarefa 1 não cobriu

> **Reescrita em 29/12/2026**, depois que o implementador da Tarefa 3 original parou sozinho (NEEDS_CONTEXT) ao achar dezenas de imports reais que a Tarefa 1 não cobriu, inclusive módulos-núcleo inteiros (`agents`, `alerts`, `privacy`, `reports`) e rotas-núcleo (`carteira`, `catalogo`, `cotacoes`, `funil`, `kits`, `relatorios`, `whatsapp`, `senha`) dependendo de módulos a cortar. O dono já decidiu os 3 pontos com impacto visível (ver Decisões do dono abaixo); o resto é a mesma mecânica da Tarefa 1.

**Decisões do dono (perguntadas nesta rodada):**
- `carteira` perde a seção de lembrete/satisfação/histórico de `retention` — some junto, sem extrair.
- `catalogo` perde a sincronização de produtos via planilha Google (`connectors`/`downloadSheet`) — some junto, sem extrair.
- `relatorios` perde a seção "relatório do diretor" (`learning/report`) **e** as análises de gargalo/meta/cenário (`reports/bottlenecks.ts`, `goal.ts`, `scenarios.ts`, que rodam sobre `learning/stats`) — tudo some junto com `learning`/`director`, sem extrair o motor estatístico.

**Files:**
- Modify: `src/app/(app)/carteira/actions.ts`, `page.tsx` (remove uso de `retention/rules` e `retention/service`: `reminders`, `SATISFACTION`, `loadLost`, `loadPurchases`, `Kind`, `Status`, `syncRetention` — e a seção de UI que esses dados alimentavam)
- Modify: `src/app/(app)/catalogo/actions.ts` (remove `clientFromEnv`/`downloadSheet` de `connectors`; mantém `parseVariants`/`toSlug` que já vêm de `@/lib/catalog-url` — conferir se este arquivo ainda importa do caminho antigo `@/modules/site/form` e corrigir pro novo caminho da Tarefa 1)
- Modify: `src/app/(app)/catalogo/[id]/page.tsx`, `src/app/(app)/kits/configurar/page.tsx` (corrigir import de `catalogUrl` pro caminho novo `@/lib/catalog-url`, não mais `@/modules/site/data` — mesma função, só import desatualizado)
- Modify: `src/app/(app)/relatorios/actions.ts`, `director.tsx`, `export/route.ts` (remove a seção de relatório do diretor, `learning/report`: `saveReport`, `ReportContent`; apagar `director.tsx` inteiro se ele só existir pra essa seção)
- Modify: `src/modules/reports/bottlenecks.ts`, `goal.ts`, `scenarios.ts` (removem as análises que dependem de `learning/stats` — `MIN_SAMPLE`, `wilson`, `reverseSimulate`, `SCENARIO_LABEL` — e de `learning/data` — `loadFacts`; se a análise inteira depender disso, o arquivo todo sai, não só o import)
- Modify: `src/app/(app)/cotacoes/gerar/page.tsx`, `src/app/(app)/funil/[id]/page.tsx`, `src/app/(app)/kits/configurar/page.tsx` (remove o atalho de pré-preencher a partir de reunião confirmada — `meetings/confirmed`: `confirmedParams`, `loadConfirmed`, `quotePath` — a tela em si fica, só o atalho de `meetings` sai)
- Modify: `src/app/(app)/marketing/materiais/actions.ts`, `page.tsx` (remove `quality/reviewer` — `contentReview`, exclusivo do estúdio — e `seasonal/service` — `missingTable`)
- Modify: `src/modules/agents/handlers.ts` (remove o registro de agente de `attendance`, `director`, `learning`, `partnerships`, `retention`, `studio`, `tenders`, `processes`, `skills` — mesma mecânica do `worker/tick.ts` na Tarefa 2, só que este arquivo ficou de fora)
- Modify: `src/modules/agents/approval-view.ts` (remove `estimatedUsd` de `studio/video`)
- Modify: `src/modules/agents/core.ts`, `src/modules/cadence/agent.ts`, `src/modules/intel/research.ts`, `src/modules/intel/sources.ts` (fallback de `promptGuidance` sem `learning/texts`, mesmo padrão do `ai/service.ts` na Tarefa 1; `agents/core.ts` também perde `MIN_SAMPLE` de `learning/stats`)
- Modify: `src/modules/agents/cycle.ts` (remove `pendingLeads` de `attendance/jobs`)
- Modify: `src/modules/alerts/collect.ts` (remove `loadBriefing` de `director/briefing`, `readySince` de `processes/runs`, `slaStatus` de `skills/active`)
- Modify: `src/modules/maintenance/jobs.ts` (remove o job que chama `runPostChecks` de `quality/post-execution`, exclusivo do estúdio)
- Modify: `src/modules/marketing/brand.ts`, `deliveries.ts`, `editorial.ts`, `jobs.ts`, `publications.ts`, `social-adapter.ts` (removem `seasonal/due` — `missingTable` —, `studio/rules` — tipo `Finding` —, `reputation/google-reviews` — `runReply` —, `quality/piece` — `preflightPiece` —, `studio/service` — `loadAsset`/`recheckAsset`/`AssetRow`; `quality/preflight` fica, não mexer)
- Modify: `src/modules/privacy/service.ts` (remove `revoke` de `meetings/service`, `anonymizeLandingEvents` de `site/landing`, `removeContent` de `reputation/service` — não há mais dado desses módulos pra revogar/anonimizar depois que saem)
- Modify: `src/app/(app)/whatsapp/actions.ts` (2ª cópia de `attendance/response`/`noteResponse` que a Tarefa 1 não pegou — mesmo tratamento: inlinar, não extrair de novo)
- Modify: `src/app/senha/actions.ts` (extrair `clientIp` de `site/hosts` pra `src/lib`, mesmo padrão da Tarefa 1 — pode ir no mesmo arquivo `src/lib/catalog-url.ts` ou um novo `src/lib/client-ip.ts`, sua escolha)
- Modify: `src/modules/materials/service.ts`, `src/modules/sales/proposal-view.ts`, `src/modules/whatsapp/jobs.ts`, `src/modules/whatsapp/send.ts` — **conferir apenas**: esses arquivos importam `quality/preflight`, `quality/semantic`, `quality/rules` ou `site/data` (tipo `Brand`) — todos ficam (quality/preflight/semantic/rules sobrevivem; site/data como re-export sobrevive até a Tarefa 4). Nenhuma mudança esperada aqui; é só a lista de "não mexer" pra não confundir com o resto.

**Interfaces:** nenhuma nova além do já definido na Tarefa 1. Produz: nenhum arquivo fora de `src/modules/{director,retention,connectors,processes,reputation,seasonal,skills,attendance,meetings,tenders,partnerships,studio,quality-partes-removidas,site,learning}` deveria importar de dentro deles depois deste task — a Tarefa 4 assume isso.

- [ ] **Step 1: Confirmar a lista completa, sem confiar só na lista acima**

Run: `grep -rlE "@/modules/(director|retention|connectors|processes|reputation|seasonal|skills|attendance|meetings|tenders|partnerships|studio|quality|site|learning)/" src/app src/modules src/lib src/worker --include=*.ts --include=*.tsx | grep -vE "^src/modules/(director|retention|connectors|processes|reputation|seasonal|skills|attendance|meetings|tenders|partnerships|studio|quality|site|learning)/"`
Compare a saída com a lista de Files acima. Se houver mais algum arquivo não listado, resolva com o mesmo padrão (extrair genérico pra `src/lib`, inlinar o mínimo, ou remover a seção/feature que dependia do módulo cortado) e registre no seu relatório — não precisa parar e perguntar de novo, a menos que seja outra mudança com impacto visível tão grande quanto as 3 que o dono já decidiu.

- [ ] **Step 2: Aplicar as mudanças listadas, arquivo por arquivo**

- [ ] **Step 3: Typecheck**

Run: `npm run typecheck`
Expected: PASS (todos os 15 módulos a cortar continuam existindo inteiros nesta tarefa — só perderam quem os chamava de fora)

- [ ] **Step 4: Rodar a suíte completa**

Run: `npm run lint && npm test`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "refactor: 2ª rodada de desacoplamento — agents, alerts, privacy, reports, carteira, catalogo, relatorios, cotacoes, funil, kits, materiais, whatsapp, senha"
```

### Task 4: Expurgo atômico dos 15 módulos cortados

> Os módulos a remover têm ciclos de dependência entre si (`director`↔`reputation`↔`connectors`↔`retention`↔`seasonal`↔`processes`↔`skills`; `studio`↔`quality`↔`learning`; `attendance` depende de vários). Não dá pra apagá-los em grupos separados sem deixar o build quebrado no meio de uma tarefa — por isso saem todos juntos, num commit só, depois que a Tarefa 3 garantiu que nada fora deles os importa mais.

**Files:**
- Delete: `src/modules/director/`, `src/modules/retention/`, `src/modules/connectors/`, `src/modules/processes/`, `src/modules/reputation/`, `src/modules/seasonal/`, `src/modules/meetings/`, `src/modules/skills/`, `src/modules/attendance/`, `src/modules/reactivation/`, `src/modules/tenders/`, `src/modules/partnerships/`, `src/modules/studio/`, `src/modules/site/`, `src/modules/learning/`
- Delete: `src/modules/quality/media.ts`, `src/modules/quality/piece.ts`, `src/modules/quality/post-execution.ts`, `src/modules/quality/reviewer.ts` (o resto de `quality` fica)
- Delete: `src/modules/intel/competitors.ts`, `src/modules/intel/competitor-watch.ts` (achados na tentativa desta tarefa: `competitor-watch.ts` depende de `learning/texts`, deletado aqui; os dois só são usados pelas rotas de `concorrencia/` — movidas pra cá por isso — e por `ai/evals.ts`, que perde o caso de avaliação de concorrência no mesmo padrão do caso de `studio` já removido na Tarefa 1. `intel/calendar.ts` e `calendar-service.ts` **não** têm esse problema e continuam na Tarefa 5)
- Delete rotas: `src/app/(app)/comando/`, `src/app/(app)/reativacao/`, `src/app/(app)/atendimento/`, `src/app/(app)/licitacoes/`, `src/app/(app)/parceiros/`, `src/app/(app)/reunioes/`, `src/app/(app)/resultados/`, `src/app/(app)/estudio/`, `src/app/(app)/site/`, `src/app/(app)/skills/`, `src/app/(app)/concorrencia/` (achada nesta tentativa, movida da Tarefa 5 junto com `intel/competitors.ts`/`competitor-watch.ts`, mesmo motivo de ordem), `src/app/(app)/carteira/feedback/` (depoimentos — só existe pra `reputation`), `src/app/(app)/configuracoes/conexoes/google/` (UI do `connectors` — achada nesta rodada, não estava no plano original), `src/app/(app)/configuracoes/qualidade/` (UI das partes de `quality` que saem — achada nesta rodada), `src/app/(app)/calendario/` (achada na 2ª rodada de desacoplamento: `calendario/campanhas/page.tsx` depende só de `seasonal`; movida pra cá — sem isso o typecheck quebra no meio desta tarefa, antes da Tarefa 5 chegar a apagar essa pasta), `src/app/(app)/processos/` (tela inteira — `page.tsx`, `actions.ts`, `[id]/page.tsx` — não estava mapeada; depende só de `processes/*`; **confirmado com o dono: sai junto mesmo sendo recente**)
- Delete: `src/app/(app)/configuracoes/carteira/modelo/route.ts` (baixa o CSV-modelo de importação de carteira; depende só de `reactivation/mapping`; **confirmado com o dono: sai junto**)
- Modify: `src/modules/ai/evals.ts` (remove o caso de avaliação que usa `intel/competitor-watch`/`intel/competitors` — `extractByRules`, `groundExtraction`, `groundSummary`, `SUMMARY_SYSTEM`, `EXTRACT_SYSTEM`, o array `observations: Observation[]`, mesmo padrão do caso de `studio` já removido na Tarefa 1; o restante de `CASES` fica)
- Modify: `src/modules/sales/proposal-view.ts` (achado nesta tentativa: importa `type Brand` de `@/modules/site/data`, que sai nesta tarefa — mover a definição de `Brand` — hoje só um type literal simples em `site/data.ts:10` — para `src/lib/catalog-url.ts`, junto das outras extrações de `site` já feitas na Tarefa 1, e importar de lá)
- Modify: `src/lib/match-imported.ts` (achado nesta tentativa: importa `addDays` de `@/modules/reactivation/queue`, que sai nesta tarefa — extrair `addDays` — uma função de uma linha — pra dentro do próprio `src/lib/match-imported.ts` ou pra `src/lib/catalog-url.ts`, sua escolha; o resto de `reactivation/queue.ts` sai junto com o módulo, sem outro chamador fora dele)
- Delete rotas públicas: `src/app/s/`, `src/app/p/`, `src/app/arte/` (serviam só o site público de `site`)
- Delete: `src/app/api/oauth/connectors/`
- Modify: `src/app/api/public/` — conferir cada rota (`art`, `material`, `page-view`, `proposal`, `proposal/question`, `quote`, `quote/upload`, `webchat`, `whatsapp-click`, `unsubscribe` (achada na tentativa desta tarefa, não estava no levantamento original)) no Step 1: todas que existem só para alimentar o site público (`s/[slug]`) ou cotação pública saem junto; se alguma for usada por outra coisa que fica, mantenha só essa
- Modify: `src/proxy.ts` (remove o desvio pro proxy de `site` antes da sessão interna)
- Delete testes: `tests/retention.test.ts`, `tests/connectors.test.ts`, `tests/connectors-content.test.ts`, `tests/connectors-documents.test.ts`, `tests/processes.test.ts`, `tests/tenders.test.ts`, `tests/partnerships.test.ts`, `tests/seasonal.test.ts`, `tests/seasonal-links.test.ts`, `tests/meetings.test.ts`, `tests/kits-meetings-0043.test.ts`, `tests/attendance.test.ts`, `tests/attendance-proposals.test.ts`, `tests/attendance-reply.test.ts`, `tests/reactivation.test.ts`, `tests/director.test.ts`, `tests/director-delegation.test.ts`, `tests/director-reputation.test.ts`, `tests/learning.test.ts`, `tests/learning-versions.test.ts`, `tests/marketing-reputation.test.ts`, `tests/studio.test.ts`, `tests/studio-library.test.ts`, `tests/ads-marketing-studio-delta22.test.ts`, `tests/site.test.ts`, `tests/site-proxy.test.ts`, `tests/skills.test.ts`, `tests/skills-consumo.test.ts`, `tests/email-conversation.test.ts` (achada na revisão da Tarefa 3: testa `attendance/email.ts` diretamente; depois da Tarefa 3, `ingestReply`/`replyText`/`asksOptOut` já têm cópia própria em `cadence/email-reply.ts`, então o arquivo original fica sem chamador fora do próprio teste até sair aqui)
- Modify: `tests/quality.test.ts` (reescrever sem os casos de `media`/`piece`/`post-execution`/`reviewer` — manter só `preflight`/`semantic`/`rules`)
- Modify/Delete: mais 23 arquivos de teste achados na tentativa desta tarefa — o grep de confirmação original (Step 1) só olha `src/ `, nunca cobriu `tests/`, então essa lista nunca tinha sido levantada. Todos dependem de pelo menos um dos 15 módulos cortados, mas a maioria também importa de módulos que ficam, então **não é pra apagar nenhum inteiro sem antes ler o arquivo** — mesmo método que esta tarefa já usou com sucesso em `tests/intel.test.ts` e `tests/quality.test.ts` numa tentativa anterior (remover só o `it`/`describe` que depende do módulo cortado; manter o resto; apagar o arquivo inteiro só se não sobrar nenhum `it` independente de módulo cortado): `tests/carteira.test.ts`, `tests/delta12.test.ts`, `tests/emergency.test.ts`, `tests/funnel-events.test.ts`, `tests/google-writes.test.ts`, `tests/kits-costs-0059.test.ts`, `tests/lacunas-diretor-processos.test.ts`, `tests/lacunas-privacidade-margem.test.ts`, `tests/lacunas-r3-03-04.test.ts`, `tests/lacunas-r3-05-14-17.test.ts`, `tests/lacunas-r3-09-11-16.test.ts`, `tests/landing-materials.test.ts`, `tests/landing.test.ts`, `tests/memory-context.test.ts`, `tests/pncp-extras.test.ts`, `tests/process-returns.test.ts`, `tests/proposal-origins.test.ts`, `tests/quality-media-post.test.ts`, `tests/r38-stages-ops.test.ts`, `tests/relatorios-lacunas.test.ts` (Tarefa 3 já tirou os casos de `learning`/`reports` daqui — conferir se sobrou algo de módulo cortado antes de mexer de novo), `tests/security-review.test.ts`, `tests/skill-runs-sanitize.test.ts`, `tests/social-api.test.ts`, `tests/webchat.test.ts`. `tests/pncp-extras.test.ts`, `tests/process-returns.test.ts` e `tests/skill-runs-sanitize.test.ts` só importam módulo cortado (sem mistura aparente) — prováveis exclusões inteiras, mas confirme lendo antes de apagar.

**Interfaces:** consome o resultado da Tarefa 3 (nada fora destes 15 módulos os importa mais). Nenhuma produzida — este é o fim da linha pra esses módulos.

- [ ] **Step 1: Confirmar, de novo, que nada fora dos 15 módulos + partes de `quality` listadas os importa**

Run: `grep -rlE "@/modules/(director|retention|connectors|processes|reputation|seasonal|skills|attendance|meetings|tenders|partnerships|studio|site|learning|reactivation)/" src/app src/modules src/lib src/worker --include=*.ts --include=*.tsx | grep -vE "^src/modules/(director|retention|connectors|processes|reputation|seasonal|skills|attendance|meetings|tenders|partnerships|studio|site|learning|reactivation)/"`
Run também pra `quality/(media|piece|post-execution|reviewer)`: `grep -rlE "@/modules/quality/(media|piece|post-execution|reviewer)" src/app src/modules src/lib src/worker --include=*.ts --include=*.tsx`
Expected: ambos vazios dentro de `src/`. **Este grep não cobre `tests/` de propósito** — a cobertura de `tests/` já foi levantada à parte e está completa na lista "Modify/Delete" dos 23 arquivos acima; não repita o grep sobre `tests/` esperando vazio, pois os 23 arquivos ainda têm imports de módulo cortado até você mesmo tratá-los no Step 3. Se o grep sobre `src/` (não `tests/`) não vier vazio, **pare e reporte BLOCKED** — três rodadas de desacoplamento (Tarefas 1, 3 e esta 2ª tentativa da 4) já aconteceram; uma quarta supresa fora de `src/` é sinal de que o levantamento ainda está incompleto, e cabe ao controlador decidir se leva ao dono de novo.

- [ ] **Step 2: Mapear as rotas de `src/app/api/public/`**

Run: `grep -rln "modules/site" src/app/api/public/`
Decida, por rota, se sai (alimenta só o site público) ou fica.

- [ ] **Step 3: Apagar tudo listado (módulos, partes de `quality`, rotas internas e públicas, API pública decidida no Step 2, testes)**

- [ ] **Step 4: Remover o desvio de `site` em `src/proxy.ts`**

- [ ] **Step 5: Reescrever `tests/quality.test.ts`**

- [ ] **Step 6: Typecheck, lint, testes**

Run: `npm run typecheck && npm run lint && npm test`
Expected: PASS

- [ ] **Step 7: Commit**

```bash
git add -A
git commit -m "feat: remove os 15 módulos cortados (director, retention, connectors, processes, reputation, seasonal, meetings, skills, attendance, reactivation, tenders, partnerships, studio, site, learning) e reduz quality ao preflight/semântica/regras"
```

---

## Fase 4 — Simplificar (não remover) `ads`, `intel`, `marketing`, `cadence`

### Task 5: Trimar `ads` para conexão + leitura de métrica, `intel` sem concorrência/calendário

**Files:**
- Delete em `src/modules/ads/`: `executor.ts`, `publish.ts`, `send.ts`, `leads.ts`, `lead-intake.ts`, `form.ts`, `funnel.ts`, `audience.ts`, `placements.ts`, `reservation.ts`, `proposals.ts`, `studio-piece.ts`, `conversions.ts`, `conversion-payloads.ts`, `check.ts`, `emergency-pause.ts`, `gate.ts`, `terms.ts`, `consent.ts`, `import.ts`, `reconcile-job.ts`, `external.ts`, `spec.ts` (conferir cada um no Step 1 — alguns podem ser usados por `metrics.ts`/`analysis.ts`/`recommend.ts` e precisam ficar ou ser fundidos)
- Keep: `src/modules/ads/account.ts`, `adapter.ts`, `connections.ts`, `oauth.ts`, `google.ts`, `meta.ts`, `http.ts`, `jobs.ts`, `metrics.ts`, `analysis.ts`, `recommend.ts`, `freshness.ts` (conexão, leitura de métrica, sugestão — `google.ts`/`meta.ts`/`http.ts` ficam se forem usados só pra ler métrica; se tiverem função de criar campanha misturada, separar primeiro)
- Delete em `src/modules/intel/`: `calendar.ts`, `calendar-service.ts` (`competitors.ts` e `competitor-watch.ts` já saíram na Tarefa 4, junto com `src/app/(app)/concorrencia/` e o caso de avaliação em `ai/evals.ts` — achado de acoplamento com `learning`, mesmo problema de ordem do `calendario/campanhas`)
- Modify: `src/lib/roles.ts` (os itens `/concorrencia` e `/calendario` já saíram na Tarefa 2, e as pastas de rota correspondentes já foram apagadas na Tarefa 4 — conferir)
- Modify: `src/app/(app)/anuncios/` (telas que hoje criam/editam campanha saem; fica só o painel de métrica — mapear no Step 1)
- Delete: `tests/ads-marketing-studio-delta22.test.ts` (se ainda não apagado na Tarefa 4), outros testes de `ads` específicos de criação de campanha (mapear no Step 1)

**Interfaces:**
- Produz: `src/modules/ads` só exporta funções de conexão (`connectAccount`, etc., nomes a conferir no código) e leitura (`fetchMetrics`, `analyze`, `recommend` — nomes a conferir). Nenhum código fora de `ads` deveria depender dos arquivos removidos; conferir no Step 1.

- [ ] **Step 1: Mapear o que cada arquivo de `ads` faz e o que cada tela de `/anuncios` chama**

Run: `grep -rn "from \"@/modules/ads" "src/app/(app)/anuncios"`
Run, para cada arquivo a remover: `grep -rln "modules/ads/<arquivo-sem-extensão>" src/ --include=*.ts --include=*.tsx`

- [ ] **Step 2: Separar, se houver, código de leitura misturado com código de criação em `google.ts`/`meta.ts`/`http.ts`**

Manter só as chamadas de leitura (GET de métrica/relatório); apagar as de escrita (criar campanha, pausar, etc.) — usar o resultado do Step 1 pra saber que funções cada arquivo de telas realmente chama.

- [ ] **Step 3: Reescrever as telas de `/anuncios` pra só mostrar o painel de métrica**

Remove formulários e ações de criar/editar campanha; mantém a leitura e a exibição da sugestão da IA (`recommend`).

- [ ] **Step 4: Apagar os arquivos de `ads` e `intel` listados, e as rotas/testes correspondentes**

- [ ] **Step 5: Typecheck, lint, testes**

Run: `npm run typecheck && npm run lint && npm test`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "refactor: ads vira leitura de métrica; intel perde concorrência e calendário"
```

### Task 6: Trimar `marketing` (sem agente de tráfego), cortar a recomendação de mídia em `ads`, e confirmar `cadence`

> **Escopo ampliado em 29/12/2026.** A 1ª tentativa desta tarefa achou que `marketing/agent.ts` (agente `traffic`) não é código morto: é o motor que roda `/anuncios/recomendacoes` (`runAnalysis()`), a tela de sugestão de mídia pela IA que a Tarefa 5 tinha mantido de propósito (lá, `funnel.ts`, `audience.ts`, `terms.ts`, `proposals.ts`, `recommend.ts`/`analysis.ts` foram mantidos porque alimentam essa tela). Perguntado, o dono decidiu **cortar a recomendação de mídia também**, não só o agente — então esta tarefa agora inclui apagar a tela e os arquivos de `ads` que só existem pra ela, além do que já estava planejado para `marketing`/`cadence`.

**Files:**
- Delete: `src/app/(app)/anuncios/recomendacoes/` (`page.tsx`, `actions.ts`) — a tela inteira de sugestão de mídia
- Delete em `src/modules/ads/`: `funnel.ts`, `audience.ts`, `terms.ts`, `proposals.ts`, `recommend.ts`, `analysis.ts` — **conferir primeiro, um por um, se algum é usado por mais alguma coisa além da tela `/anuncios/recomendacoes`** (ex.: o painel de métrica simples que a Tarefa 5 manteve). Se algum tiver outro consumidor legítimo, ele fica (ou só a parte usada por `/anuncios/recomendacoes` sai, mantendo o resto) — não é pra apagar um arquivo usado em outro lugar só porque está nesta lista.
- Delete em `src/modules/marketing/`: `agent.ts` (agente `traffic`), e qualquer arquivo só usado por ele (mapear no Step 1)
- Modify: `src/modules/agents/registry.ts`, `handlers.ts`, `cycle.ts` — remove o registro do agente `traffic` (a Tarefa 5 já tinha removido `ads.change`/`calendar.read`/`competitors.save` das ferramentas; agora o agente inteiro sai, já que não sobra ferramenta nenhuma pra ele)
- Keep: `src/modules/ads/account.ts`, `adapter.ts` (se ainda existir — conferir, a Tarefa 5 pode já ter removido), `connections.ts`, `oauth.ts`, `google.ts`, `meta.ts`, `http.ts`, `jobs.ts`, `metrics.ts`, `freshness.ts` — o painel de métrica pura, sem sugestão de IA
- Keep: `src/modules/marketing/attribution.ts`, `channels.ts`, `report.ts`, `report-data.ts` (confirmado na Tarefa 3 que não depende de reputation — nada a trimar), `jobs.ts` (sem o job do agente de tráfego)
- Modify: `src/worker/tick.ts` (remover o job do agente `traffic` de `marketing`, se registrado à parte)
- Test: `tests/cadence*.test.ts` — rodar sem alterar; é só confirmação de que `cadence` não quebrou com as remoções das Tarefas 3-5

**Interfaces:** nenhuma nova.

- [ ] **Step 1: Mapear o que `marketing/agent.ts` usa, quem usa `marketing/agent.ts`, e o que mais (além da tela `/anuncios/recomendacoes`) usa cada arquivo de `ads/` da lista de apagar acima**

Run: `grep -n "from \"@/modules" src/modules/marketing/agent.ts`
Run: `grep -rln "marketing/agent" src/`
Run, para cada arquivo de `ads/` da lista: `grep -rln "modules/ads/<nome-sem-extensão>" src/ --include=*.ts --include=*.tsx | grep -v "^src/modules/ads/\|^src/app/(app)/anuncios/recomendacoes/"`
Expected (último grep): vazio — se não estiver, decida por arquivo (manter o resto, cortar só a parte usada pela tela) em vez de apagar tudo cegamente.

- [ ] **Step 2: Apagar a tela `/anuncios/recomendacoes/`, os arquivos de `ads/` confirmados como exclusivos dela, `marketing/agent.ts`, e o registro do agente `traffic` em `agents/{registry,handlers,cycle}.ts`; ajustar `jobs.ts`/`tick.ts`**

- [ ] **Step 3: Rodar a suíte completa de `cadence`**

Run: `npm test -- cadence`
Expected: PASS (confirma que as Tarefas 3-4 não deixaram `cadence` quebrado)

- [ ] **Step 4: Typecheck, lint, testes**

Run: `npm run typecheck && npm run lint && npm test`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "refactor: marketing perde o agente de tráfego"
```

---

## Fase 5 — Verificação final, migração e documentação

### Task 7: Suíte completa e verificador de telas

**Files:** nenhum arquivo de produto — só verificação.

- [ ] **Step 1: Suíte completa**

Run: `npm run lint && npm run typecheck && npm test && npm run build`
Expected: PASS em tudo (o `build` precisa das variáveis fictícias, como no CI — ver `.github/workflows/ci.yml`)

- [ ] **Step 2: Verificador de telas**

Run: `npm run test:ui`
Expected: PASS, sem link morto pras rotas apagadas (ele navega pelo menu; se um item de menu sumiu mas a rota ficou, ou vice-versa, aparece aqui)

- [ ] **Step 3: Se algo falhar, voltar à tarefa correspondente, corrigir, re-rodar este step — não seguir pra Tarefa 8 com falha pendente**

### Task 8: Migração 0065 — `DROP` das tabelas dos módulos removidos (não aplicada)

**Files:**
- Create: `supabase/migrations/0065_remove_cut_modules.sql`
- Modify: `tests/rls-matrix.test.ts` (remover as entradas das tabelas apagadas)
- Modify: `tests/db-harness.ts` se ele listar migrações por nome (conferir)

**Interfaces:** nenhuma — é SQL de infraestrutura.

- [ ] **Step 1: Listar as tabelas de cada módulo removido, cruzando migrações 0002–0059 com os nomes de módulo**

Run, pra cada módulo removido: `grep -ln "<nome do módulo ou palavra-chave da tabela>" supabase/migrations/*.sql`
Monte a lista final de tabelas (ex.: `public_tenders`, `landing_pages`, `creative_briefs`, `creative_assets`, `partnerships`, `partnership_referrals`, `partnership_referral_events`, `director_reports`, `experiments`, `experiment_assignments`, `strategy_changes`, `google_reviews` ou equivalente de `reputation`, `calendar_events`, `competitors`, `competitor_observations`, `agent_configs`/`agent_tasks`/`agent_runs` só se forem exclusivos de módulo removido — **conferir se `agents` como módulo central continua, caso em que essas tabelas ficam** — e as demais específicas de `seasonal`, `meetings`, `connectors`, `skills`, `processes`, `attendance`, `retention`, `reactivation`, `quality` nas partes removidas, `studio`, `site` encontradas no Step 1).

- [ ] **Step 2: Reconferir contagem zero em cada tabela listada, no Supabase do projeto "Radar B2B" (`yodayfgscugxkakkmvcp`)**

Run (via MCP do Supabase, `execute_sql`, uma consulta `select 'tabela' t, count(*) n from tabela union all ...` como a já feita nesta conversa): confirmar `n=0` em todas antes de escrever o `DROP`. Se qualquer uma tiver `n>0`, parar e levar de volta ao dono — não escrever `DROP` pra ela.

- [ ] **Step 3: Escrever `0065_remove_cut_modules.sql` com um `DROP TABLE IF EXISTS <tabela> CASCADE;` por tabela confirmada, e um comentário no topo do arquivo avisando que a contagem deve ser reconferida de novo antes de qualquer `apply_migration`**

- [ ] **Step 4: Remover as linhas correspondentes de `tests/rls-matrix.test.ts`**

- [ ] **Step 5: Rodar a suíte com a migração nova aplicada só no banco de teste (PGlite)**

Run: `npm test`
Expected: PASS (`tests/db-harness.ts` aplica todas as migrações, inclusive a 0065, no banco de teste — isso não toca produção)

- [ ] **Step 6: Commit — sem aplicar em produção**

```bash
git add supabase/migrations/0065_remove_cut_modules.sql tests/rls-matrix.test.ts
git commit -m "feat: migração 0065 (não aplicada) remove tabelas dos módulos cortados"
```

### Task 9: Atualizar a documentação

**Files:**
- Modify: `README.md` (visão, estrutura resumida, lista de migrações)
- Modify: `AGENTS.md` (estado, estrutura)
- Modify: `docs/radar-4.0/CONTINUACAO.md` e demais docs de `docs/radar-4.0/` que citam módulos removidos

- [ ] **Step 1: Atualizar `README.md` e `AGENTS.md` com a nova lista de módulos e o novo fluxo (busca de empresa → WhatsApp → orçamento → fechamento; anúncios só leitura)**

- [ ] **Step 2: Atualizar `docs/radar-4.0/CONTINUACAO.md` e o que mais citar módulos removidos, registrando a data e o motivo do corte**

- [ ] **Step 3: Commit**

```bash
git add README.md AGENTS.md docs/
git commit -m "docs: atualiza documentação pro escopo simplificado"
```
