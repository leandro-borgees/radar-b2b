# Central de Leads v2 — agente de prospecção sob demanda — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dar ao dono um comando disparado manualmente no Claude Code
("execute o agente de prospecção") que roda, dentro de uma única execução,
um lote de buscas da biblioteca de termos das duas frentes (demanda
explícita e sinal antecipado), sem aprovação por consulta, salva os achados
como sinais revisáveis no Radar e devolve um relatório agregado.

**Architecture:** Uma função de orquestração nova (`runProspecting`) chama,
em sequência, a função de pesquisa já existente (`runResearch`) uma vez por
termo selecionado da biblioteca, parando por orçamento, cota diária ou fonte
indisponível. Um script CLI (padrão de `scripts/bootstrap.ts`) expõe isso
como `npm run prospect`, e um agente de Claude Code documenta como invocá-lo.
Nenhuma automação de navegador, nenhuma tabela nova, nenhum servidor.

**Tech Stack:** TypeScript, tsx (execução do script), Supabase (service role
via `adminClient()`), Vitest + `tests/db-harness.ts` (PGlite) para os testes
de `runProspecting`.

**Spec:** `docs/superpowers/specs/2027-01-01-central-leads-v2-design.md`

## Global Constraints

- Sem cron, worker residente, agendador ou execução recorrente (spec, Non-goals).
- Sem automação de navegador contra o LinkedIn; descoberta do LinkedIn só via
  `site:linkedin.com/posts ...` como texto de query para o provedor de busca
  já configurado (spec, Goals/Non-goals).
- Sem nova integração paga; usa só `intel/web-search.ts` já configurado (spec, Non-goals).
- Sem migração nova, sem tabela nova — reaproveita `signals` e `research_runs` (spec, Non-goals).
- A execução consome a mesma cota diária de pesquisa já existente
  (`DAILY_LIMIT = 20` em `src/modules/intel/quota.ts`), nunca uma paralela (spec, Restrições).
- Workspace/tenant sempre resolvido no servidor, nunca por parâmetro de entrada (spec, Restrições; `CLAUDE.md`).
- Biblioteca deve incluir as 165+ expressões das seções 4 e 5 do Prompt Master V2, nas duas frentes.

## Review Focus

- Termo cuja resolução de `{mes}`/`{ano}` já foi rodada recentemente não deve
  ser repetida sem necessidade — `runProspecting` deve evitar repetir, dentro
  do orçamento, um `request` já presente em `research_runs` nos últimos 7 dias.
- Cota diária atingida no meio da execução deve **parar o lote e devolver o
  que já foi salvo**, não falhar a execução inteira silenciosamente.
- Uma fonte/termo que devolve erro (não cota) não pode travar os termos
  seguintes: o erro é registrado por item no relatório e o loop continua.
- Orçamento (`budget`) deve ser respeitado mesmo quando a biblioteca tem mais
  termos disponíveis — nunca rodar a biblioteca inteira de uma vez por padrão.
- Termo de `front: "explicit"` (demanda explícita) não pode ser descartado só
  por aparecer ao lado de concorrentes nos resultados — isso é regra do
  `ai-search`/`research` já existente, mas o relatório da prospecção não deve
  reclassificar esses itens como erro/ruído.

---

## Task 1: Biblioteca de termos das duas frentes

**Files:**
- Create: `src/modules/signals/prospecting-library.ts`
- Test: `tests/prospecting-library.test.ts`

**Interfaces:**
- Produces:
  - `export type Front = "explicit" | "signal";`
  - `export type LibraryTerm = { id: string; front: Front; category: string; priority: "alta" | "media" | "baixa"; template: string };`
  - `export const LIBRARY: LibraryTerm[];`
  - `export function resolveTerm(term: LibraryTerm, today: string): string;` — troca `{mes}` (nome do mês em português, minúsculo) e `{ano}` (ano de 4 dígitos) pela data de `today` (formato `YYYY-MM-DD`); template sem placeholder volta inalterado.
  - `export function pickTerms(opts: { front?: Front | "all"; budget: number; exclude?: Set<string> }): LibraryTerm[];` — filtra por `front` (`"all"` = sem filtro), remove `id` presente em `exclude`, ordena por prioridade (`alta` > `media` > `baixa`) preservando a ordem da frente menos coberta primeiro quando `front === "all"` (intercalar uma frente e outra), corta em `budget`.

- [ ] **Step 1: Escrever o teste de `resolveTerm`**

```ts
import { describe, expect, it } from "vitest";
import { LIBRARY, pickTerms, resolveTerm } from "@/modules/signals/prospecting-library";

describe("biblioteca de termos", () => {
  it("resolve {mes} e {ano} a partir da data de hoje", () => {
    const term = { id: "x", front: "signal" as const, category: "feiras", priority: "alta" as const, template: "nosso estande \"{mes}\" \"{ano}\"" };
    expect(resolveTerm(term, "2027-03-15")).toBe('nosso estande "março" "2027"');
  });
  it("template sem placeholder volta igual", () => {
    const term = { id: "y", front: "explicit" as const, category: "brindes", priority: "alta" as const, template: "procuro fornecedor de brindes" };
    expect(resolveTerm(term, "2027-03-15")).toBe("procuro fornecedor de brindes");
  });
});
```

- [ ] **Step 2: Rodar e confirmar falha**

Run: `npx vitest run tests/prospecting-library.test.ts`
Expected: FAIL — módulo não existe.

- [ ] **Step 3: Implementar `resolveTerm`**

Mapa de 12 meses em português minúsculo indexado por `Number(today.slice(5,7))`; `{ano}` vira `today.slice(0,4)`.

- [ ] **Step 4: Rodar e confirmar sucesso**

Run: `npx vitest run tests/prospecting-library.test.ts`
Expected: PASS

- [ ] **Step 5: Popular `LIBRARY` com as 165+ expressões do Prompt Master V2**

Transcrever as seções 4 (demanda explícita — `front: "explicit"`, categorias
`brindes_fornecedor`, `kits_personalizados`, `embalagens`, `cotacoes`) e 5
(sinal antecipado — `front: "signal"`, categorias `A` a `J` do prompt:
inauguracoes, feiras, convencoes, aniversarios, lancamentos, patrocinios,
franquias, fabricas_sedes, contratacoes, experimental), uma entrada por
expressão entre aspas do prompt, `priority` conforme a seção do prompt
("ALTA"/"MUITO ALTA" → `"alta"`; "MÉDIA-ALTA" → `"media"`; "EXPERIMENTAL" →
`"baixa"`). Para cada categoria de sinal antecipado, acrescentar 1 a 2
variantes com `site:linkedin.com/posts "..."` (descoberta indexada, nunca
acesso direto), como o próprio termo, sem campo booleano separado — é só mais
um `template`.

- [ ] **Step 6: Escrever o teste de `pickTerms`**

```ts
it("pickTerms respeita orçamento, filtro de frente e exclusão", () => {
  const picked = pickTerms({ front: "explicit", budget: 5, exclude: new Set() });
  expect(picked).toHaveLength(5);
  expect(picked.every((t) => t.front === "explicit")).toBe(true);
});
it("pickTerms com front 'all' intercala as duas frentes", () => {
  const picked = pickTerms({ front: "all", budget: 4, exclude: new Set() });
  expect(new Set(picked.map((t) => t.front)).size).toBeGreaterThan(1);
});
it("pickTerms nunca repete um id excluído", () => {
  const [first] = pickTerms({ front: "all", budget: 1, exclude: new Set() });
  const rest = pickTerms({ front: "all", budget: LIBRARY.length, exclude: new Set([first.id]) });
  expect(rest.some((t) => t.id === first.id)).toBe(false);
});
```

- [ ] **Step 7: Implementar `pickTerms`**

- [ ] **Step 8: Rodar toda a suíte do arquivo e confirmar sucesso**

Run: `npx vitest run tests/prospecting-library.test.ts`
Expected: PASS (todos os casos)

- [ ] **Step 9: Commit**

```bash
git add src/modules/signals/prospecting-library.ts tests/prospecting-library.test.ts
git commit -m "feat: biblioteca de termos da prospeccao (duas frentes)"
```

---

## Task 2: Orquestração autônoma sobre `runResearch`

**Files:**
- Create: `src/modules/signals/prospecting.ts`
- Test: `tests/prospecting.test.ts`

**Interfaces:**
- Consumes:
  - `LIBRARY`, `pickTerms`, `resolveTerm`, `type LibraryTerm` de `./prospecting-library` (Task 1).
  - `runResearch(deps: ResearchDeps, request: string): Promise<ResearchResult>` de `@/modules/intel/research` (existente, já lido — `ResearchResult = { error: string } | { items: FoundItem[]; notice?: string; runId: string | null; added: number; duplicates: number }`).
  - `type ResearchDeps` de `@/modules/intel/research` (existente).
- Produces:
  - `export type ProspectingOptions = { front?: "explicit" | "signal" | "all"; budget?: number };`
  - `export type TermOutcome = { term: string; status: "done" | "error"; found: number; added: number; duplicates: number; error?: string };`
  - `export type ProspectingReport = { terms: TermOutcome[]; totals: { queries: number; found: number; added: number; duplicates: number; errors: number }; priorityBuckets: { A: number; B: number; C: number }; stoppedReason: "budget" | "quota" | "library_exhausted"; };`
  - `export async function runProspecting(deps: ResearchDeps, opts: ProspectingOptions): Promise<ProspectingReport>;`

**Notas de implementação** (decisões já tomadas, não reabrir):
- `budget` padrão 20 (mesmo valor do `DAILY_LIMIT`, para nunca estourar a
  cota numa única execução mesmo sem nenhuma outra pesquisa no dia).
- Para excluir termos já rodados, consultar `deps.db.from("research_runs").select("request").eq("workspace_id", deps.workspaceId).gte("created_at", <7 dias atrás>)` e casar por `resolveTerm(term, deps.today) === request` — monta o `exclude` (por `id`, cruzando `LIBRARY` com os `request` batidos) antes de chamar `pickTerms`.
- Loop: para cada termo de `pickTerms(...)`, chamar `await runResearch(deps, resolveTerm(term, deps.today))`. Se `"error" in result` e a mensagem contiver `"Cota"` (cota diária/mensal atingida): parar o loop imediatamente, `stoppedReason: "quota"`, sem tentar mais termos. Qualquer outro erro: registrar em `terms` como `status: "error"` e seguir para o próximo termo.
- Resultado sem erro: registrar `status: "done"`, `found: result.items.length`, `added: result.added`, `duplicates: result.duplicates`.
- `priorityBuckets`: ao final do loop, buscar em `signals` os registros com `workspace_id = deps.workspaceId` e `collected_at >= <início da execução>` (guardar `const startedAt = new Date().toISOString()` antes do loop), somar por faixa de `priority` (`>= 70` → A, `>= 40` → B, resto → C), replicando os cortes de `classOf` em `@/modules/scoring/score.ts` (75/50) não se aplica aqui — `priority()` é uma escala diferente (0–100 heurística de fila, não o score de lead); usar 70/40 como cortes próprios desta função, documentados no comentário do arquivo.
- `stoppedReason`: `"budget"` quando o loop terminou por ter processado todos os termos de `pickTerms` (tamanho igual ao `budget` pedido) sem bater cota; `"library_exhausted"` quando `pickTerms` devolveu menos termos que o `budget` (nada mais a rodar nesta frente/exclusão); `"quota"` como acima.

- [ ] **Step 1: Escrever o teste de orquestração básica (mock de `runResearch`)**

```ts
import { describe, expect, it, vi } from "vitest";
vi.mock("@/modules/intel/research", () => ({ runResearch: vi.fn() }));
import { runResearch } from "@/modules/intel/research";
import { runProspecting } from "@/modules/signals/prospecting";

const db = { from: () => ({ select: () => ({ eq: () => ({ gte: async () => ({ data: [], error: null }) }) }) }) } as any;

it("roda até o orçamento e agrega totais", async () => {
  (runResearch as any).mockResolvedValue({ items: [], added: 2, duplicates: 1, runId: "r1" });
  const report = await runProspecting({ db, workspaceId: "w1", userId: null, today: "2027-01-01", search: {} as any } as any, { budget: 3, front: "explicit" });
  expect(runResearch).toHaveBeenCalledTimes(3);
  expect(report.totals).toMatchObject({ queries: 3, added: 6, duplicates: 3, errors: 0 });
});
```

- [ ] **Step 2: Rodar e confirmar falha**

Run: `npx vitest run tests/prospecting.test.ts`
Expected: FAIL — módulo não existe.

- [ ] **Step 3: Implementar o esqueleto de `runProspecting`** (sem `priorityBuckets` reais ainda — devolver `{ A: 0, B: 0, C: 0 }`)

- [ ] **Step 4: Rodar e confirmar sucesso do Step 1**

Run: `npx vitest run tests/prospecting.test.ts -t "roda até o orçamento"`
Expected: PASS

- [ ] **Step 5: Escrever o teste de parada por cota**

```ts
it("para no primeiro erro de cota e não tenta mais termos", async () => {
  (runResearch as any).mockResolvedValueOnce({ error: "Cota diária de pesquisas atingida. Tente amanhã." });
  const report = await runProspecting({ db, workspaceId: "w1", userId: null, today: "2027-01-01", search: {} as any } as any, { budget: 5, front: "explicit" });
  expect(runResearch).toHaveBeenCalledTimes(1);
  expect(report.stoppedReason).toBe("quota");
});
```

- [ ] **Step 6: Rodar e confirmar falha, depois implementar a checagem de cota, depois confirmar sucesso**

Run: `npx vitest run tests/prospecting.test.ts`
Expected: PASS (todos)

- [ ] **Step 7: Escrever o teste de erro não-cota seguindo o loop**

```ts
it("erro de uma fonte não trava as próximas", async () => {
  (runResearch as any).mockResolvedValueOnce({ error: "Falha ao ler a fonte." }).mockResolvedValue({ items: [], added: 0, duplicates: 0, runId: null });
  const report = await runProspecting({ db, workspaceId: "w1", userId: null, today: "2027-01-01", search: {} as any } as any, { budget: 3, front: "explicit" });
  expect(runResearch).toHaveBeenCalledTimes(3);
  expect(report.terms[0]).toMatchObject({ status: "error" });
  expect(report.totals.errors).toBe(1);
});
```

- [ ] **Step 8: Implementar e confirmar sucesso**

Run: `npx vitest run tests/prospecting.test.ts`
Expected: PASS (todos)

- [ ] **Step 9: Escrever o teste de exclusão de termos recentes**

```ts
it("não repete um termo já pesquisado nos últimos 7 dias", async () => {
  const resolved = resolveTerm(LIBRARY.find((t) => t.front === "explicit")!, "2027-01-01");
  const dbWithHistory = { from: () => ({ select: () => ({ eq: () => ({ gte: async () => ({ data: [{ request: resolved }], error: null }) }) }) }) } as any;
  (runResearch as any).mockResolvedValue({ items: [], added: 0, duplicates: 0, runId: null });
  await runProspecting({ db: dbWithHistory, workspaceId: "w1", userId: null, today: "2027-01-01", search: {} as any } as any, { budget: 1, front: "explicit" });
  expect(runResearch).not.toHaveBeenCalledWith(expect.anything(), resolved);
});
```

- [ ] **Step 10: Implementar a consulta de exclusão e confirmar sucesso**

Run: `npx vitest run tests/prospecting.test.ts`
Expected: PASS (todos)

- [ ] **Step 11: Teste de integração com banco real (PGlite) para `priorityBuckets`**

Usar `tests/db-harness.ts` (padrão de `tests/signals.test.ts`): criar workspace,
inserir 3 linhas em `signals` com `priority` 80, 50 e 10, chamar
`runProspecting` com `runResearch` mockado para não adicionar nada além
dessas (ou inserir as linhas com `collected_at` após `startedAt` capturado
antes da chamada), e checar `report.priorityBuckets` igual a `{ A: 1, B: 1, C: 1 }`.

- [ ] **Step 12: Implementar a consulta de `priorityBuckets` e confirmar sucesso**

Run: `npx vitest run tests/prospecting.test.ts`
Expected: PASS (todos)

- [ ] **Step 13: Commit**

```bash
git add src/modules/signals/prospecting.ts tests/prospecting.test.ts
git commit -m "feat: orquestracao autonoma de prospeccao sobre runResearch"
```

---

## Task 3: CLI `scripts/prospect.ts` e comando `npm run prospect`

**Files:**
- Create: `scripts/prospect.ts`
- Modify: `package.json` (`scripts`)

**Interfaces:**
- Consumes: `runProspecting`, `type ProspectingOptions` de `@/modules/signals/prospecting` (Task 2); `searchDeps` de `@/modules/intel/research-deps`; `adminClient` de `@/lib/supabase/admin`; `today` de `@/lib/format`.

- [ ] **Step 1: Implementar `scripts/prospect.ts`**

Seguir o padrão de `scripts/bootstrap.ts` (helper `must`, `adminClient()`,
leitura de `process.argv`). Ler `--budget N` (default 20, limitado a
`DAILY_LIMIT` de `@/modules/intel/quota`) e `--frente explicita|sinais|todas`
(default `todas`, mapeado para `"explicit" | "signal" | "all"`). Resolver o
workspace pelo `slug` `"geobrindes"` (mesmo padrão do bootstrap) — se não
existir, `console.error` e `process.exit(1)` pedindo rodar
`npm run bootstrap` antes. Montar `deps: ResearchDeps` com
`db: adminClient(), workspaceId: ws.id, userId: null, today: today(ws.timezone)`
e `search: searchDeps(ws.id, { agent: "prospecting" })`. Chamar
`runProspecting`, depois `console.log` um resumo legível: total de queries,
achados/salvos/duplicados, `priorityBuckets`, `stoppedReason`, e o link
`${appUrl()}/sinais` (de `@/lib/env`).

- [ ] **Step 2: Adicionar o script no `package.json`**

```json
"prospect": "tsx --env-file=.env.local scripts/prospect.ts"
```

- [ ] **Step 3: Rodar o typecheck**

Run: `npm run typecheck`
Expected: sem erros novos.

- [ ] **Step 4: Commit**

```bash
git add scripts/prospect.ts package.json
git commit -m "feat: comando npm run prospect para disparar a prospeccao"
```

---

## Task 4: Agente de Claude Code e documentação

**Files:**
- Create: `.claude/agents/linkedin-prospeccao.md`
- Modify: `CLAUDE.md` (seção "Estado", registrar o que foi entregue)

**Interfaces:** nenhuma (arquivo de instrução, sem código).

- [ ] **Step 1: Escrever `.claude/agents/linkedin-prospeccao.md`**

Frontmatter conforme a convenção de agentes do Claude Code instalada neste
ambiente (conferir formato real de outro agente em `.claude/agents/`, se
houver algum; senão, frontmatter mínimo `name`/`description`/`tools`).
Corpo: explica que o agente só age quando o dono pede explicitamente "execute
a prospecção" (ou variantes); passos: (1) rodar
`npm run prospect -- --budget <N> --frente <explicita|sinais|todas>` via
Bash, lendo o `<N>`/frente do pedido do dono quando informado, senão usar os
padrões; (2) ler a saída do comando; (3) se o dono junto do pedido também
quiser cobertura de LinkedIn, lembrar que isso é busca manual assistida,
feita à parte (uma consulta por vez, com Claude in Chrome, nunca em loop) —
não faz parte deste comando; (4) relatar ao dono em português o resumo e o
link para `/sinais`; (5) nunca disparar o comando sozinho, nunca agendar,
nunca repetir sem novo pedido.

- [ ] **Step 2: Atualizar `CLAUDE.md`**

Na seção "Estado", substituir a linha "Pesquisa em andamento... nenhum código
ou migração criada" por um resumo do que foi entregue (módulo, script,
agente, design doc e plano) e o que falta (homologação com dado real,
registrado como pendente — nenhuma execução real ainda rodou fora dos testes).

- [ ] **Step 3: Commit**

```bash
git add .claude/agents/linkedin-prospeccao.md CLAUDE.md
git commit -m "docs: agente de prospeccao e estado do projeto"
```

---

## Self-Review

1. **Spec coverage:** biblioteca das duas frentes com `{mes}`/`{ano}` e
   variantes LinkedIn indexadas (Task 1); loop autônomo sobre `runResearch`
   sem aprovação por termo, respeitando cota e orçamento, classificação
   agregada (Task 2); invocação manual via comando único (Task 3); como o
   dono aciona pelo Claude Code e fica registrado no projeto (Task 4). Import
   automático e dedupe continuam sendo o que `runResearch`/`storeSignals` já
   fazem — não há task própria porque não há código novo a escrever ali.
2. **Step scan:** cada step de teste tem asserts concretos; cada step de
   código tem assinatura e arquivo; nenhum "TBD" deixado.
3. **Type consistency:** `ProspectingOptions`, `TermOutcome`,
   `ProspectingReport` definidos uma vez na Task 2 e só consumidos depois
   (Task 3); `LibraryTerm`/`Front` definidos na Task 1 e só consumidos depois.
4. **Review Focus:** as 5 entradas do Review Focus acima têm, cada uma, um
   teste correspondente (Task 2, Steps 1/5/7/9; a quinta — termo explícito
   não virar "erro" — é coberta implicitamente pelo Step 1, que só marca
   `"error"` quando `runResearch` devolve `{ error }`, nunca por conteúdo do
   item).
5. **Proportion:** plano é mais longo que o código final por causa dos casos
   de teste escritos por extenso (prática do projeto) e da transcrição da
   biblioteca de termos no Step 5 da Task 1, que é dado, não lógica.
