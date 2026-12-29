# Captação automática de empresas por CNAE/segmento/cidade — Plano de implementação

> **Para quem executar:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development (recomendado) ou superpowers:executing-plans. Os passos usam checkbox (`- [ ]`) para acompanhamento.

**Goal:** Todo dia, sem clique do operador, varrer a base aberta do CNPJ (Minha Receita) pelos alvos CNAE+UF+cidade cadastrados, registrar até 30 empresas novas por dia numa fila própria ("Empresas para prospectar"), já com prioridade herdada do segmento que trouxe cada uma.

**Architecture:** Reaproveita a infraestrutura que já existe — `prospecting/receita.ts` (busca/paginação na Minha Receita), `prospecting/register.ts` (cadastro/dedupe por CNPJ) e o padrão de job diário do worker (`radar/jobs.ts` + `tick.ts`). A novidade é: uma tabela de configuração (`prospect_targets`) dizendo quais CNAE+UF+cidade varrer, um orquestrador (`discover.ts`) que roda um alvo por vez respeitando a cota diária, e uma tela própria pra revisar o que foi achado — sem tocar `/sinais`, `/empresas/localizar` nem o funil de oportunidades.

**Tech Stack:** Next.js (App Router)/React Server Components, Supabase (Postgres + RLS), Zod, Vitest + PGlite.

**Spec:** `docs/superpowers/specs/2026-12-29-captacao-automatica-leads-design.md`

## Global Constraints

- Falha fechada: workspace em pausa de emergência não roda a varredura (mesmo `holdIfPaused` dos outros jobs); alvo que falhar (cidade não encontrada, API fora do ar, busca que não terminou a tempo) nunca interrompe os alvos seguintes.
- Nunca mais de 30 empresas novas (`outcome: "created"`) por workspace por dia — corta no meio de uma página de resultado se precisar, sem buscar a próxima página nem o próximo alvo neste ciclo.
- `prospect_targets` não aceita duplicata: `unique (workspace_id, cnae, uf, city)`.
- Nada aqui envia mensagem, cria oportunidade ou contata ninguém — é só descoberta e priorização; o operador decide o resto manualmente, como já faz com qualquer empresa do CRM.
- PT-BR em interface, mensagens, commits. Migração nova: 0067 (a 0066 já está aplicada). CRLF preservado onde já existir.

## Review Focus

- Dois alvos com o mesmo CNAE+UF+cidade só podem existir se vierem de chamadas diferentes tentando o mesmo cadastro — a constraint única deve rejeitar a segunda, não silenciar.
- Uma página de busca que traz, por exemplo, 12 empresas novas quando só restam 5 na cota do dia: as 5 primeiras entram, as outras 7 são descartadas sem nunca serem gravadas (nem em `companies`, nem em nenhuma fila de "pendente").
- `search()` devolvendo `{ job: string }` (busca ampla que não terminou a tempo) não pode travar o ciclo diário nem gerar erro fatal — é tratado como esse alvo ter falhado hoje.
- `registerCompanies` retornando `"duplicate"` (nome igual, sem CNPJ) deve gerar um log estruturado (mesmo padrão `console.error(JSON.stringify(...))` do worker), nunca ficar em silêncio total nem travar o ciclo.
- A tela `/empresas/prospectar` não pode mostrar empresa cujo `prospect_status` já foi mudado por outro operador entre o carregamento da lista e o clique no botão (ação idempotente: marcar uma empresa que já saiu de `'new'` não deve dar erro, só não fazer nada).

---

### Task 1: Migração 0067 — `prospect_targets` e colunas em `companies`

**Arquivos:**
- Criar: `supabase/migrations/0067_prospect_targets.sql`
- Modificar: `tests/rls-matrix.test.ts`

**Interfaces:**
- Produz a tabela `public.prospect_targets` (`id, workspace_id, segment text, priority text check in ('A','B','C'), cnae text, uf text, city text, weight int not null default 0, active bool not null default true, last_run_at timestamptz, created_at timestamptz not null default now()`, `unique (workspace_id, cnae, uf, city)`) e as colunas `companies.prospect_status text check in ('new','reviewed','dismissed')`, `companies.prospect_score int`, `companies.prospect_found_at timestamptz` (todas nullable).

- [ ] **Passo 1: Escrever a migração**

```sql
-- 0067: alvos de captação automática (CNAE+UF+cidade) e marcação de empresa achada pela varredura.
-- Aditiva. Sem rodar o job novo (Task 3), nada muda no comportamento atual.
create table public.prospect_targets (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  segment text not null,
  priority text not null check (priority in ('A','B','C')),
  cnae text not null check (cnae ~ '^[0-9]{7}$'),
  uf text not null check (uf ~ '^[A-Z]{2}$'),
  city text not null,
  weight int not null default 0,
  active boolean not null default true,
  last_run_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, cnae, uf, city)
);
select private.apply_rls('prospect_targets', '{owner,commercial_manager,sales}', '{owner,commercial_manager,sales}');

alter table public.companies add column prospect_status text check (prospect_status in ('new','reviewed','dismissed'));
alter table public.companies add column prospect_score int;
alter table public.companies add column prospect_found_at timestamptz;
```

- [ ] **Passo 2: Entrada na matriz de RLS**

Em `tests/rls-matrix.test.ts`, no objeto `TABLES`, junto das outras tabelas com leitura/escrita `C` (`owner, commercial_manager, sales`):

```ts
prospect_targets: spec(C, C, (c, n) => ({ workspace_id: c.ws, segment: "Tecnologia", priority: "A", cnae: `62${n}5501`.slice(0, 7), uf: "SP", city: "São Paulo" })),
```

(usar um `cnae` diferente por `n` pra não colidir com a `unique (workspace_id, cnae, uf, city)` entre as linhas que o próprio teste semeia).

- [ ] **Passo 3: Rodar os testes**

Rodar: `npx vitest run tests/rls-matrix.test.ts tests/db.test.ts`
Esperado: todos passam (a migração aplica limpo no PGlite, a nova tabela aparece na matriz com o mesmo comportamento das demais `C`/`C`).

- [ ] **Passo 4: Commit**

```bash
git add supabase/migrations/0067_prospect_targets.sql tests/rls-matrix.test.ts
git commit -m "feat: adiciona alvos de captação automática e marcação de empresa prospectada"
```

---

### Task 2: `discover.ts` — orquestração da varredura diária

**Arquivos:**
- Criar: `src/modules/prospecting/discover.ts`
- Teste: `tests/prospect-discover.test.ts`

**Interfaces:**
- Consome: `search`, `cityCode`, `type Company` de `@/modules/prospecting/receita` (já existem); `registerCompanies`, `type Registered` de `@/modules/prospecting/register` (já existem).
- Produz: `type Target = { id: string; cnae: string; uf: string; city: string; priority: "A" | "B" | "C"; weight: number }` e `async function discoverDaily(db: SupabaseClient, workspaceId: string, targets: Target[], dailyCap = 30, deps: Deps = {}): Promise<{ created: number; errors: string[] }>` (usado pela Task 3). `deps` é o mesmo tipo `Deps` de `receita.ts` (`fetch`/`sleep`/`now`), repassado pra `search`/`cityCode` nos testes.

- [ ] **Passo 1: Escrever os testes que falham**

Em `tests/prospect-discover.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest";
import { discoverDaily } from "../src/modules/prospecting/discover";
import * as receita from "../src/modules/prospecting/receita";
import * as register from "../src/modules/prospecting/register";

const target = (over: Partial<Parameters<typeof discoverDaily>[2][0]> = {}) =>
  ({ id: "t1", cnae: "6201501", uf: "SP", city: "São Paulo", priority: "A" as const, weight: 10, ...over });
const company = (cnpj: string) => ({ cnpj, name: `Empresa ${cnpj}`, tradeName: null, cnae: "6201501", cnaeLabel: null,
  city: "São Paulo", state: "SP", size: null, status: "ATIVA", district: null, zone: null });

it("respeita a cota diária mesmo com uma página maior que o restante", async () => {
  vi.spyOn(receita, "cityCode").mockResolvedValue("3550308");
  vi.spyOn(receita, "search").mockResolvedValue({ companies: [company("1"), company("2"), company("3")], inactive: 0, cursor: "x" });
  vi.spyOn(register, "registerCompanies").mockResolvedValue([
    { cnpj: "1", name: "Empresa 1", outcome: "created", id: "c1" },
    { cnpj: "2", name: "Empresa 2", outcome: "created", id: "c2" },
    { cnpj: "3", name: "Empresa 3", outcome: "created", id: "c3" },
  ]);
  const result = await discoverDaily({} as never, "w1", [target()], 2);
  expect(result.created).toBe(2);
  // Não busca a próxima página (search chamado só 1 vez) nem outro alvo.
  expect(receita.search).toHaveBeenCalledTimes(1);
});

it("alvo com job pendente (202) é tratado como falha deste ciclo e não trava os seguintes", async () => {
  vi.spyOn(receita, "cityCode").mockResolvedValue("3550308");
  vi.spyOn(receita, "search")
    .mockResolvedValueOnce({ job: "token-1" })
    .mockResolvedValueOnce({ companies: [company("9")], inactive: 0, cursor: null });
  vi.spyOn(register, "registerCompanies").mockResolvedValue([{ cnpj: "9", name: "Empresa 9", outcome: "created", id: "c9" }]);
  const result = await discoverDaily({} as never, "w1", [target({ id: "t1" }), target({ id: "t2", cnae: "6202300" })], 30);
  expect(result.created).toBe(1);
  expect(result.errors).toHaveLength(1);
});

it("cityCode que falha não interrompe o alvo seguinte", async () => {
  vi.spyOn(receita, "cityCode").mockRejectedValueOnce(new Error("cidade não encontrada")).mockResolvedValueOnce("3550308");
  vi.spyOn(receita, "search").mockResolvedValue({ companies: [company("5")], inactive: 0, cursor: null });
  vi.spyOn(register, "registerCompanies").mockResolvedValue([{ cnpj: "5", name: "Empresa 5", outcome: "created", id: "c5" }]);
  const result = await discoverDaily({} as never, "w1", [target({ id: "t1" }), target({ id: "t2", cnae: "6202300" })], 30);
  expect(result.created).toBe(1);
  expect(result.errors).toHaveLength(1);
});

it("outcome duplicate gera um log, não interrompe e não conta pra cota", async () => {
  const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(receita, "cityCode").mockResolvedValue("3550308");
  vi.spyOn(receita, "search").mockResolvedValue({ companies: [company("7")], inactive: 0, cursor: null });
  vi.spyOn(register, "registerCompanies").mockResolvedValue([{ cnpj: "7", name: "Empresa 7", outcome: "duplicate" }]);
  const result = await discoverDaily({} as never, "w1", [target()], 30);
  expect(result.created).toBe(0);
  expect(errSpy).toHaveBeenCalled();
  errSpy.mockRestore();
});
```

- [ ] **Passo 2: Rodar e confirmar que falha**

Rodar: `npx vitest run tests/prospect-discover.test.ts`
Esperado: falha por `discoverDaily` não existir ainda.

- [ ] **Passo 3: Implementar `discoverDaily` em `src/modules/prospecting/discover.ts`**

Para cada alvo da lista, nesta ordem, parando assim que `created` atingir `dailyCap`:
1. `try`/`catch` em volta de `cityCode(target.uf, target.city, deps)`; em caso de erro, registra em `errors` e passa pro próximo alvo (`continue`).
2. Chama `search({ uf: target.uf, cnae: target.cnae, cityCode }, deps)`. Se a resposta tiver `job` (não terminou a tempo), registra em `errors` e `continue` — nunca re-chama `search` com esse `job` no mesmo ciclo.
3. Senão, chama `registerCompanies(db, workspaceId, page.companies)`.
4. Para os resultados com `outcome === "created"`: grava `prospect_status: "new"`, `prospect_score` (A→100, B→60, C→30, mais `target.weight`) e `prospect_found_at: new Date().toISOString()` nesses `companies` (um `update` por `id`, ou um único `update` em lote se preferir), até o limite do que falta pra `dailyCap` — o excedente da página (se a página tiver mais `created` do que cabe) não é gravado.
5. Para os resultados com `outcome === "duplicate"`: `console.error(JSON.stringify({ level: "warn", module: "prospecting.discover", outcome: "duplicate", cnpj: r.cnpj, name: r.name }))`.
6. Soma ao `created` total e segue pro próximo alvo se ainda não atingiu `dailyCap`.

Retorna `{ created, errors }`.

- [ ] **Passo 4: Rodar os testes**

Rodar: `npx vitest run tests/prospect-discover.test.ts`
Esperado: todos passam.

- [ ] **Passo 5: Commit**

```bash
git add src/modules/prospecting/discover.ts tests/prospect-discover.test.ts
git commit -m "feat: orquestra a varredura diária por CNAE/UF/cidade respeitando a cota"
```

---

### Task 3: Job diário — `prospecting/jobs.ts` e registro no worker

**Arquivos:**
- Criar: `src/modules/prospecting/jobs.ts`
- Modificar: `src/worker/tick.ts`
- Teste: `tests/prospect-jobs.test.ts`

**Interfaces:**
- Consome: `enqueue`, `type ModuleJobs` de `@/lib/jobs`; `pausedWorkspaces` de `@/modules/maintenance/pause`; `today` de `@/lib/format`; `discoverDaily` de `./discover` (Task 2); `type Target` (Task 2).
- Produz: `export const jobs: ModuleJobs` (consumido só por `tick.ts`).

- [ ] **Passo 1: Escrever o teste que falha**

Em `tests/prospect-jobs.test.ts`, no mesmo estilo de `tests/radar-jobs.test.ts` (se existir) ou de um `fakeDb` simples: confirmar que `schedule()` enfileira um job por workspace ativo (ignorando pausados) com `dedupeKey` do tipo `` `prospect:${workspaceId}:${today(zone)}` `` e que o handler `"prospecting.discover"` chama `discoverDaily` com os alvos `active = true` do workspace, ordenados por `last_run_at` (nulo primeiro), e atualiza `last_run_at` dos alvos processados.

- [ ] **Passo 2: Rodar e confirmar que falha**

Rodar: `npx vitest run tests/prospect-jobs.test.ts`

- [ ] **Passo 3: Implementar `src/modules/prospecting/jobs.ts`**

Seguir exatamente o padrão de `src/modules/radar/jobs.ts`: `schedule(db)` busca workspaces (via `pausedWorkspaces` pra pular pausados) e `enqueue`s um job `"prospecting.discover"` por workspace por dia; o handler busca `prospect_targets` com `active = true` do workspace, ordenados por `last_run_at` (nulo primeiro), chama `discoverDaily(db, workspaceId, targets, 30)`, e grava `last_run_at = now()` nos alvos efetivamente tentados (inclusive os que falharam).

- [ ] **Passo 4: Registrar em `src/worker/tick.ts`**

Importar `jobs as prospecting from "@/modules/prospecting/jobs"` e incluir `prospecting` no array `modules`.

- [ ] **Passo 5: Rodar os testes**

Rodar: `npx vitest run tests/prospect-jobs.test.ts`

- [ ] **Passo 6: Commit**

```bash
git add src/modules/prospecting/jobs.ts src/worker/tick.ts tests/prospect-jobs.test.ts
git commit -m "feat: agenda a varredura diária de captação automática no worker"
```

---

### Task 4: Tela "Empresas para prospectar"

**Arquivos:**
- Criar: `src/app/(app)/empresas/prospectar/page.tsx`
- Criar: `src/app/(app)/empresas/prospectar/actions.ts`

**Interfaces:**
- Consome: `requireContext`, `COMMERCIAL` (já existem, mesmo padrão de `/empresas/localizar`).
- Produz: página listando `companies` com `prospect_status = 'new'`, e as server actions `markReviewed(form)` / `dismiss(form)`.

- [ ] **Passo 1: Página**

Em `src/app/(app)/empresas/prospectar/page.tsx`: `requireContext(COMMERCIAL)`, consulta `companies` com `select("id,name,city,state,cnae,segment,prospect_score,prospect_found_at").eq("workspace_id", ws).eq("prospect_status", "new").order("prospect_score", { ascending: false }).order("prospect_found_at", { ascending: false })`, lista cada empresa com nome, cidade/UF, segmento, e dois botões ligados às actions abaixo, mais um link pra `/empresas/{id}` (ficha normal da empresa, já existente).

- [ ] **Passo 2: Actions**

```ts
"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";

const back = "/empresas/prospectar";
const uuid = (v: unknown) => z.uuid().safeParse(v).data;

async function setStatus(form: FormData, status: "reviewed" | "dismissed") {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const id = uuid(form.get("id"));
  if (!id) return;
  // Idempotente: só muda quem ainda está 'new' (outro operador pode já ter mexido).
  await supabase.from("companies").update({ prospect_status: status })
    .eq("workspace_id", workspace.id).eq("id", id).eq("prospect_status", "new");
  revalidatePath(back);
}

export const markReviewed = (form: FormData) => setStatus(form, "reviewed");
export const dismiss = (form: FormData) => setStatus(form, "dismissed");
```

- [ ] **Passo 3: Verificar as telas**

Rodar: `npm run test:ui`
Esperado: 0 regressões; a nova tela abre e lista sem erro mesmo sem nenhuma empresa `prospect_status='new'` (estado vazio).

- [ ] **Passo 4: Rodar a suíte completa**

Rodar: `npm test`
Esperado: todos os testes passam (Tasks 1–3 inclusive).

- [ ] **Passo 5: Commit**

```bash
git add "src/app/(app)/empresas/prospectar"
git commit -m "feat: tela de revisão das empresas achadas pela captação automática"
```

---

## O que fica pendente depois deste plano (fora de escopo, por decisão do dono)

- Validar/ampliar a lista de CNAEs em `prospect_targets` além dos 3 de exemplo (eventos, tecnologia, construtoras) — editado diretamente via SQL por enquanto, sem tela própria nesta entrega.
- Aplicar a migração 0067 em produção e dar push/merge: só com pedido explícito do dono.
- Monitoramento de anúncios (Google/Meta Ads): segue fora de escopo.
