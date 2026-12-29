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
- Keep (trimmed): `src/modules/quality/preflight.ts`, `src/modules/quality/semantic.ts`, `src/modules/quality/rules.ts` — ficam; `src/modules/quality/media.ts`, `piece.ts`, `post-execution.ts`, `reviewer.ts` saem na Tarefa 8 (são só do estúdio)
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

### Task 3: Grupo A — módulos isolados sem rota dedicada conhecida

**Files:**
- Delete: `src/modules/retention/`, `src/modules/connectors/`, `src/modules/processes/`
- Delete: `src/app/(app)/skills/` fica para a Tarefa 7 (skills tem rota própria, ver abaixo) — **não** incluir aqui
- Delete: `tests/retention.test.ts`, `tests/connectors.test.ts`, `tests/connectors-content.test.ts`, `tests/connectors-documents.test.ts`, `tests/processes.test.ts`
- Modify: `src/app/api/oauth/connectors/` (rota de callback OAuth do connectors — apagar o diretório)

**Interfaces:** nenhuma — estes três módulos, depois da Tarefa 1, não são importados por ninguém fora deles mesmos.

- [ ] **Step 1: Confirmar que nada mais importa esses três módulos**

Run: `grep -rln "modules/retention\|modules/connectors\|modules/processes" src/ tests/ --include=*.ts --include=*.tsx | grep -v "^src/modules/retention\|^src/modules/connectors\|^src/modules/processes"`
Expected: saída vazia (depois da Tarefa 1 e 2)

- [ ] **Step 2: Apagar os diretórios e testes listados**

- [ ] **Step 3: Typecheck e lint**

Run: `npm run typecheck && npm run lint`
Expected: PASS

- [ ] **Step 4: Testes**

Run: `npm test`
Expected: PASS (suíte sem os arquivos apagados)

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: remove módulos retention, connectors e processes"
```

### Task 4: Grupo B — `tenders`, `partnerships`, `seasonal`, `meetings`

**Files:**
- Delete: `src/modules/tenders/`, `src/modules/partnerships/`, `src/modules/seasonal/`, `src/modules/meetings/`
- Delete: `src/app/(app)/licitacoes/`, `src/app/(app)/parceiros/`, `src/app/(app)/reunioes/`
- Delete: `tests/tenders.test.ts`, `tests/partnerships.test.ts`, `tests/seasonal.test.ts`, `tests/seasonal-links.test.ts`, `tests/meetings.test.ts`, `tests/kits-meetings-0043.test.ts`

**Interfaces:** nenhuma externa, mesma checagem da Tarefa 3. `seasonal` não tem rota própria encontrada nesta checagem — conferir no Step 1 se existe uma antes de seguir sem apagar rota nenhuma pra ele.

- [ ] **Step 1: Confirmar que nada mais importa, e procurar rota de `seasonal` se houver**

Run: `grep -rln "modules/tenders\|modules/partnerships\|modules/seasonal\|modules/meetings" src/ tests/ --include=*.ts --include=*.tsx | grep -v "^src/modules/tenders\|^src/modules/partnerships\|^src/modules/seasonal\|^src/modules/meetings"`
Expected: saída vazia

- [ ] **Step 2: Apagar os diretórios, rotas e testes listados**

- [ ] **Step 3: Typecheck, lint, testes**

Run: `npm run typecheck && npm run lint && npm test`
Expected: PASS

- [ ] **Step 4: Commit**

```bash
git add -A
git commit -m "feat: remove módulos tenders, partnerships, seasonal e meetings"
```

### Task 5: Grupo C — `attendance`, `reactivation`

**Files:**
- Delete: `src/modules/attendance/`, `src/modules/reactivation/`
- Delete: `src/app/(app)/atendimento/`, `src/app/(app)/reativacao/`
- Delete: `tests/attendance.test.ts`, `tests/attendance-proposals.test.ts`, `tests/attendance-reply.test.ts`, `tests/reactivation.test.ts`
- Modify: `src/modules/cadence/send.ts:21` (removido já na Tarefa 1? **Não** — essa linha (`ingestReply` de `@/modules/attendance/email`) não estava na lista da Tarefa 1; tratar aqui)

**Interfaces:** `cadence/send.ts` usa `ingestReply` de `attendance/email` — confirmar no Step 1 o que essa função faz e decidir: se for só log/registro de resposta recebida por cadência, inlinar o mínimo necessário dentro de `cadence`; se for mais, é sinal de que `attendance` não é tão isolado quanto pensado — nesse caso, parar e levar de volta ao dono antes de apagar (ver Review Focus).

- [ ] **Step 1: Ler `cadence/send.ts` e `attendance/email.ts` e decidir a extração**

Run: `grep -n "ingestReply" -r src/modules/cadence src/modules/attendance`

- [ ] **Step 2: Extrair ou inlinar o mínimo de `ingestReply` em `cadence`, remover o import de `attendance`**

- [ ] **Step 3: Confirmar que nada mais importa `attendance`/`reactivation`**

Run: `grep -rln "modules/attendance\|modules/reactivation" src/ tests/ --include=*.ts --include=*.tsx | grep -v "^src/modules/attendance\|^src/modules/reactivation"`
Expected: saída vazia

- [ ] **Step 4: Apagar os diretórios, rotas e testes**

- [ ] **Step 5: Typecheck, lint, testes**

Run: `npm run typecheck && npm run lint && npm test`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "feat: remove módulos attendance e reactivation"
```

### Task 6: Grupo D — `director`, `learning`, `resultados`, `comando`

**Files:**
- Delete: `src/modules/director/`, `src/modules/learning/`
- Delete: `src/app/(app)/comando/`, `src/app/(app)/resultados/`
- Delete: `tests/director.test.ts`, `tests/director-delegation.test.ts`, `tests/learning.test.ts`, `tests/learning-versions.test.ts`
- Note: `tests/director-reputation.test.ts` fica para a Tarefa 7 (depende também de `reputation`)

**Interfaces:** nenhuma — depois da Tarefa 1 (que tratou `ai/service.ts`), nada fora de `director`/`learning` os importa.

- [ ] **Step 1: Confirmar**

Run: `grep -rln "modules/director\|modules/learning" src/ tests/ --include=*.ts --include=*.tsx | grep -v "^src/modules/director\|^src/modules/learning\|director-reputation"`
Expected: saída vazia

- [ ] **Step 2: Apagar**

- [ ] **Step 3: Typecheck, lint, testes**

Run: `npm run typecheck && npm run lint && npm test`
Expected: PASS

- [ ] **Step 4: Commit**

```bash
git add -A
git commit -m "feat: remove módulos director e learning"
```

### Task 7: Grupo E — `reputation` e o acoplamento com `carteira/feedback`

**Files:**
- Delete: `src/modules/reputation/`
- Delete: `src/app/(app)/carteira/feedback/` (depoimentos/avaliação — único propósito é `reputation`)
- Delete: `tests/director-reputation.test.ts`, `tests/marketing-reputation.test.ts`
- Modify: `src/modules/marketing/report-data.ts` e `report.ts` (conferir e remover qualquer seção de relatório que só exista pra mostrar dado de `reputation`)

**Interfaces:** nenhuma — `carteira/feedback` e os dois relatórios de `marketing` são os únicos consumidores fora do próprio módulo (achados nesta conversa).

- [ ] **Step 1: Confirmar o uso em `marketing/report-data.ts` e `report.ts`**

Run: `grep -n "reputation\|google-reviews" src/modules/marketing/report-data.ts src/modules/marketing/report.ts`

- [ ] **Step 2: Remover a seção de reputação desses dois arquivos**

- [ ] **Step 3: Confirmar que nada mais importa `reputation`**

Run: `grep -rln "modules/reputation" src/ tests/ --include=*.ts --include=*.tsx | grep -v "^src/modules/reputation"`
Expected: saída vazia

- [ ] **Step 4: Apagar `src/modules/reputation/`, `src/app/(app)/carteira/feedback/` e os testes listados**

- [ ] **Step 5: Typecheck, lint, testes**

Run: `npm run typecheck && npm run lint && npm test`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "feat: remove módulo reputation e a página de depoimentos"
```

### Task 8: Grupo F — `studio`, `quality` (trimmed), `site`, `skills`

**Files:**
- Delete: `src/modules/studio/`
- Delete: `src/modules/quality/media.ts`, `src/modules/quality/piece.ts`, `src/modules/quality/post-execution.ts`, `src/modules/quality/reviewer.ts` (o resto de `quality` fica, ver Tarefa 1)
- Delete: `src/modules/site/` (depois de confirmar que `data.ts`, `form.ts`, `origin.ts` já não têm as 4 funções extraídas na Tarefa 1)
- Delete: `src/modules/skills/`
- Delete: `src/app/(app)/estudio/`, `src/app/(app)/site/`, `src/app/s/`, `src/app/p/`, `src/app/arte/` (rotas públicas — existiam só pra servir o site público e cotação pública de `site`), `src/app/(app)/skills/`
- Delete: `tests/studio.test.ts`, `tests/studio-library.test.ts`, `tests/ads-marketing-studio-delta22.test.ts`, `tests/quality.test.ts` (reescrever, não só apagar — ver Step 2), `tests/quality-media-post.test.ts`, `tests/site.test.ts`, `tests/site-proxy.test.ts`, `tests/skills.test.ts`, `tests/skills-consumo.test.ts`
- Modify: `src/proxy.ts` (hoje desvia pro proxy de `site` antes da sessão interna — remover esse desvio; conferir `src/modules/site/proxy.ts` antes de apagar)

**Interfaces:** consome o resultado da Tarefa 1 (as 4 funções já extraídas de `site`, `quality` já trimmed). `src/app/api/public/quote` (fluxo de cotação pública citado em `ARQUITETURA.md`) também depende de `site` — confirmar no Step 1 e decidir se esse endpoint de API sai junto (provavelmente sim, já que não há mais site público pra gerar o lead).

- [ ] **Step 1: Mapear tudo que depende de `site`/`studio`/`skills` antes de apagar, incluindo API pública**

Run: `grep -rln "modules/site\|modules/studio\|modules/skills" src/app/api src/app/s src/app/p src/app/arte src/proxy.ts`

- [ ] **Step 2: Reescrever `tests/quality.test.ts` sem os casos de `media`/`piece`/`post-execution`/`reviewer`**

Manter só os testes de `preflight`/`semantic`/`rules`.

- [ ] **Step 3: Remover o desvio de `site` em `src/proxy.ts`**

- [ ] **Step 4: Apagar os módulos, rotas e testes listados (depois de resolver o Step 1)**

- [ ] **Step 5: Typecheck, lint, testes**

Run: `npm run typecheck && npm run lint && npm test`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "feat: remove módulos studio, site e skills; reduz quality ao preflight/semântica"
```

---

## Fase 4 — Simplificar (não remover) `ads`, `intel`, `marketing`, `cadence`

### Task 9: Trimar `ads` para conexão + leitura de métrica, `intel` sem concorrência/calendário

**Files:**
- Delete em `src/modules/ads/`: `executor.ts`, `publish.ts`, `send.ts`, `leads.ts`, `lead-intake.ts`, `form.ts`, `funnel.ts`, `audience.ts`, `placements.ts`, `reservation.ts`, `proposals.ts`, `studio-piece.ts`, `conversions.ts`, `conversion-payloads.ts`, `check.ts`, `emergency-pause.ts`, `gate.ts`, `terms.ts`, `consent.ts`, `import.ts`, `reconcile-job.ts`, `external.ts`, `spec.ts` (conferir cada um no Step 1 — alguns podem ser usados por `metrics.ts`/`analysis.ts`/`recommend.ts` e precisam ficar ou ser fundidos)
- Keep: `src/modules/ads/account.ts`, `adapter.ts`, `connections.ts`, `oauth.ts`, `google.ts`, `meta.ts`, `http.ts`, `jobs.ts`, `metrics.ts`, `analysis.ts`, `recommend.ts`, `freshness.ts` (conexão, leitura de métrica, sugestão — `google.ts`/`meta.ts`/`http.ts` ficam se forem usados só pra ler métrica; se tiverem função de criar campanha misturada, separar primeiro)
- Delete em `src/modules/intel/`: `competitors.ts`, `competitor-watch.ts`, `calendar.ts`, `calendar-service.ts`
- Delete: `src/app/(app)/calendario/`, `src/app/(app)/concorrencia/`
- Modify: `src/lib/roles.ts` (os itens `/calendario` e `/concorrencia` já saíram na Tarefa 2 — conferir)
- Modify: `src/app/(app)/anuncios/` (telas que hoje criam/editam campanha saem; fica só o painel de métrica — mapear no Step 1)
- Delete: `tests/ads-marketing-studio-delta22.test.ts` (se ainda não apagado na Tarefa 8), outros testes de `ads` específicos de criação de campanha (mapear no Step 1)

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

### Task 10: Trimar `marketing` (sem agente de tráfego) e confirmar `cadence`

**Files:**
- Delete em `src/modules/marketing/`: `agent.ts` (agente `traffic`), e qualquer arquivo só usado por ele (mapear no Step 1)
- Keep: `attribution.ts`, `channels.ts`, `report.ts`, `report-data.ts` (já trimmed na Tarefa 7), `jobs.ts` (sem o job do agente de tráfego)
- Modify: `src/worker/tick.ts` (remover o job do agente `traffic` de `marketing`, se registrado à parte)
- Test: `tests/cadence*.test.ts` — rodar sem alterar; é só confirmação de que `cadence` não quebrou com as remoções das Tarefas 3–9

**Interfaces:** nenhuma nova.

- [ ] **Step 1: Mapear o que `marketing/agent.ts` usa e quem usa `marketing/agent.ts`**

Run: `grep -n "from \"@/modules" src/modules/marketing/agent.ts`
Run: `grep -rln "marketing/agent" src/`

- [ ] **Step 2: Apagar `marketing/agent.ts` e ajustar `jobs.ts`/`tick.ts`**

- [ ] **Step 3: Rodar a suíte completa de `cadence`**

Run: `npm test -- cadence`
Expected: PASS (confirma que a Tarefa 5, Step 1-2, não deixou `cadence` quebrado)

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

### Task 11: Suíte completa e verificador de telas

**Files:** nenhum arquivo de produto — só verificação.

- [ ] **Step 1: Suíte completa**

Run: `npm run lint && npm run typecheck && npm test && npm run build`
Expected: PASS em tudo (o `build` precisa das variáveis fictícias, como no CI — ver `.github/workflows/ci.yml`)

- [ ] **Step 2: Verificador de telas**

Run: `npm run test:ui`
Expected: PASS, sem link morto pras rotas apagadas (ele navega pelo menu; se um item de menu sumiu mas a rota ficou, ou vice-versa, aparece aqui)

- [ ] **Step 3: Se algo falhar, voltar à tarefa correspondente, corrigir, re-rodar este step — não seguir pra Tarefa 12 com falha pendente**

### Task 12: Migração 0065 — `DROP` das tabelas dos módulos removidos (não aplicada)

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

### Task 13: Atualizar a documentação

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
