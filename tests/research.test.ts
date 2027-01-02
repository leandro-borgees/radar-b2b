import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { parseIntent } from "@/modules/assistant/rules";
import { confirmProposal } from "@/modules/assistant/service";
import { runResearch, suggestQueries } from "@/modules/intel/research";
import type { FoundItem } from "@/modules/signals/ai-search";
import { sourceMetrics, suggestSources } from "@/modules/intel/research-metrics";
import { anthropicWebSearch, SEARCH_FEE_MICROS, type SearchDeps } from "@/modules/intel/web-search";

const url = "https://jornal.com.br/a";
const item = { kind: "inauguration", companyName: "Clínica Sol", description: "Vai inaugurar na Mooca.", occursOn: "2027-01-10",
  city: "São Paulo", evidence: "resumo", sourceUrl: url, hypothesis: "brindes de inauguração" };
const response = (items: unknown[]) => ({
  stop_reason: "end_turn", usage: { input_tokens: 1000, output_tokens: 100, server_tool_use: { web_search_requests: 2 } },
  content: [
    { type: "server_tool_use", id: "s", name: "web_search", input: { query: "clínicas inauguração zona leste" } },
    { type: "web_search_tool_result", tool_use_id: "s", content: [{ type: "web_search_result", url, title: "Notícia", page_age: "December 1, 2026" }] },
    { type: "text", text: "achei", citations: [{ type: "web_search_result_location", url, cited_text: "abre em janeiro" }] },
    { type: "web_search_tool_result", tool_use_id: "s2", content: [] },
    { type: "text", text: JSON.stringify({ items }) },
  ],
});
const deps = (over: Partial<SearchDeps> = {}): SearchDeps => ({
  provider: "anthropic", model: "claude-sonnet-5-6", limit: 200_000, used: async () => 0, record: vi.fn(async () => {}),
  claude: { beta: { messages: { stream: () => ({ finalMessage: async () => response([item]) as never }) } } }, ...over,
});

/** Banco simulado: só o que o motor de pesquisa usa. */
function fakeDb(opts: { migrated?: boolean; signals?: Record<string, unknown>[]; runsToday?: number } = {}) {
  const saved: Record<string, Record<string, unknown>[]> = { signals: [...(opts.signals ?? [])], research_runs: [] };
  const from = (table: string) => {
    const filters: ((r: Record<string, unknown>) => boolean)[] = [];
    let counting = false, inserted: Record<string, unknown>[] | null = null;
    const result = () => {
      if (table === "research_runs" && opts.migrated === false) return { data: null, count: null, error: { code: "PGRST205", message: "no table" } };
      if (counting) return { data: [], count: opts.runsToday ?? 0, error: null };
      if (table === "workspaces") return { data: { timezone: "America/Sao_Paulo", commercial_rules: {} }, error: null };
      if (table === "radar_settings") return { data: null, error: null };
      return { data: inserted ?? (saved[table] ?? []).filter((r) => filters.every((f) => f(r))), error: null };
    };
    const q: Record<string, unknown> = {
      select: (_c: string, o?: { count?: string }) => { counting = Boolean(o?.count); return q; },
      eq: () => q, order: () => q, limit: () => q, range: () => q,
      in: (col: string, values: unknown[]) => { if (table === "signals" && col !== "kind") filters.push((r) => values.includes(r[col])); return q; },
      gte: (col: string, value: string) => { filters.push((r) => String(r[col] ?? "") >= value); return q; },
      insert: (row: Record<string, unknown>) => { saved[table].push(row); inserted = [{ id: "run-1" }]; return q; },
      upsert: (rows: Record<string, unknown>[]) => { saved[table].push(...rows); inserted = rows.map((r) => ({ id: "s", status: r.status })); return q; },
      single: async () => { const r = result(); return { ...r, data: Array.isArray(r.data) ? r.data[0] : r.data }; },
      maybeSingle: async () => result(),
      then: (ok: (v: unknown) => unknown) => ok(result()),
    };
    return q;
  };
  return { db: { from } as unknown as SupabaseClient, saved };
}
const run = (db: SupabaseClient, search = deps()) =>
  runResearch({ db, workspaceId: "w", userId: "u", today: "2026-12-26", search, autoSave: true }, "clínicas com inauguração na zona leste");

describe("adaptador de pesquisa", () => {
  it("sem chave não há provedor", () => {
    expect(anthropicWebSearch(deps({ claude: undefined }))).toBeNull();
    expect(anthropicWebSearch(deps({ provider: "openai" }))).toBeNull();
  });
  it("registra consultas, data, trecho e custo com a tarifa por busca", async () => {
    const settle = vi.fn(async () => {});
    const out = await anthropicWebSearch(deps({ reserve: async () => "r", settle }))!.search({ system: "s", prompt: "p", purpose: "x" });
    expect(out.trace).toMatchObject({ queries: ["clínicas inauguração zona leste"], searches: 2,
      hits: [{ url, publishedOn: "2026-12-01", quotes: ["abre em janeiro"] }], costMicros: 2000 + 1000 + 2 * SEARCH_FEE_MICROS });
    expect(settle).toHaveBeenCalledWith("r", 1100, { input: 1000, output: 100, extraMicros: 2 * SEARCH_FEE_MICROS });
  });
});

describe("motor de pesquisa", () => {
  it("salva para revisão, separa hipótese e não duplica ao repetir", async () => {
    const { db, saved } = fakeDb();
    expect(await run(db)).toMatchObject({ added: 1, duplicates: 0, runId: "run-1" });
    expect(saved.signals[0]).toMatchObject({ status: "needs_review", fact_level: "hypothesis", published_on: "2026-12-01", source_url: url });
    expect(saved.signals[0].evidence).toBe("Trecho citado: abre em janeiro\nHipótese: brindes de inauguração");
    expect(saved.research_runs[0]).toMatchObject({ status: "done", searches: 2, added: 1 });
    expect(await run(db)).toMatchObject({ added: 0, duplicates: 1, items: [] });
  });
  it("tagItem marca cada item antes de salvar (validação programática, ex. fora do domínio pedido)", async () => {
    const { db, saved } = fakeDb();
    const tagItem = (i: FoundItem) => ({ ...i, evidence: `[marcado] ${i.evidence ?? ""}` });
    await runResearch({ db, workspaceId: "w", userId: "u", today: "2026-12-26", autoSave: true, tagItem,
      search: deps() }, "clínicas com inauguração na zona leste");
    expect(saved.signals[0].evidence).toMatch(/^\[marcado\]/);
  });
  it("extraGuidance (base de conhecimento do agente de prospecção) entra no prompt do sistema, além da preferência de estilo do time", async () => {
    const stream = vi.fn(() => ({ finalMessage: async () => response([item]) as never }));
    const { db } = fakeDb();
    await runResearch({ db, workspaceId: "w", userId: "u", today: "2026-12-26", autoSave: true,
      search: deps({ claude: { beta: { messages: { stream } } } }), extraGuidance: "REGRA ESPECIAL DA PROSPECÇÃO" },
      "clínicas com inauguração na zona leste");
    expect(stream).toHaveBeenCalledWith(expect.objectContaining({ system: expect.stringContaining("REGRA ESPECIAL DA PROSPECÇÃO") }), expect.anything());
  });
  it("não repete a empresa no mesmo mês, mas libera em outro mês", async () => {
    const { db, saved } = fakeDb({ signals: [{
      company_name: "Clínica Sol", dedupe_key: "outro-fato-qualquer", collected_at: "2026-12-01T00:00:00Z",
    }] });
    expect(await run(db)).toMatchObject({ added: 0, duplicates: 1, items: [] });
    expect(saved.signals).toHaveLength(1);
    const next = runResearch({ db, workspaceId: "w", userId: "u", today: "2027-01-05", search: deps(), autoSave: true },
      "clínicas com inauguração na zona leste");
    expect(await next).toMatchObject({ added: 1, duplicates: 0 });
  });
  it("sinal descartado no mesmo mês ainda suprime a empresa", async () => {
    const { db, saved } = fakeDb({ signals: [{
      company_name: "Clínica Sol", dedupe_key: "outro-fato-qualquer", collected_at: "2026-12-01T00:00:00Z", status: "dismissed",
    }] });
    expect(await run(db)).toMatchObject({ added: 0, duplicates: 1, items: [] });
    expect(saved.signals).toHaveLength(1);
  });
  it("sem a migração 0021 a pesquisa paga é bloqueada", async () => {
    const stream = vi.fn();
    const { db, saved } = fakeDb({ migrated: false });
    expect(await run(db, deps({ claude: { beta: { messages: { stream } } } }))).toHaveProperty("error", expect.stringContaining("0021"));
    expect(stream).not.toHaveBeenCalled();
    expect(saved.signals).toEqual([]);
  });
  it("cota diária e falta de chave não chamam a API nem inventam resultado", async () => {
    const stream = vi.fn();
    const search = deps({ claude: { beta: { messages: { stream } } } });
    expect(await run(fakeDb({ runsToday: 20 }).db, search)).toHaveProperty("error", expect.stringContaining("Cota"));
    const { db, saved } = fakeDb();
    expect(await run(db, deps({ claude: undefined }))).toHaveProperty("error", expect.stringContaining("ANTHROPIC_API_KEY"));
    expect(stream).not.toHaveBeenCalled();
    expect(saved.research_runs).toEqual([]);
  });
});

describe("pedidos e fontes", () => {
  it("reconhece pedido de pesquisa em linguagem comum", () => {
    expect(parseIntent("Encontre clínicas que anunciaram inaugurações na Zona Leste nos próximos 90 dias"))
      .toMatchObject({ type: "web_research" });
    expect(parseIntent("o que está atrasado?")).toBeNull();
  });
  it("gera consultas só com perfil", () => {
    expect(suggestQueries({})).toEqual([]);
    expect(suggestQueries({ segments: ["clínicas"], priority_zones: ["Zona Leste"] })[0]).toContain("clínicas em Zona Leste");
  });
  it("mede por fonte e não sugere rede social nem fonte já cadastrada", () => {
    const s = { company_id: "c", opportunity_id: "o", company_name: "A", source_name: "x.com.br", status: "accepted" };
    expect(sourceMetrics([s, { ...s, status: "dismissed" }], new Map([["c", 2]]), new Set(["o"]))[0])
      .toMatchObject({ signals: 2, companies: 1, accepted: 1, dismissed: 1, contacts: 2, opportunities: 1, sales: 1 });
    const hit = (u: string) => ({ url: u, companies: ["A"] });
    expect(suggestSources([{ results: [hit("https://instagram.com/p"), hit("https://acsp.org.br/n"), hit("https://ja.com.br/x")] }],
      ["https://www.ja.com.br"])).toMatchObject([{ domain: "acsp.org.br", kind: "Associação ou entidade" }]);
  });
  it("confirmação sem pesquisa disponível libera a proposta para nova tentativa", async () => {
    const updates: unknown[] = [];
    const chain = (data: unknown) => {
      const q: Record<string, unknown> = { select: () => q, eq: () => q, is: () => q,
        update: (v: unknown) => { updates.push(v); return q; },
        maybeSingle: async () => ({ data, error: null }), then: (ok: (v: unknown) => unknown) => ok({ data: [{ id: "m" }], error: null }) };
      return q;
    };
    const admin = { from: () => chain({ sources: [{ proposal: { type: "web_research", query: "feiras em Barueri" } }] }) } as unknown as SupabaseClient;
    const r = await confirmProposal({ db: admin, admin, workspace: { id: "w", timezone: "UTC" }, userId: "u", handlers: [], canRunAgents: false,
      research: async () => ({ error: "Cota" }) }, "m");
    expect(r).toEqual({ error: "Cota" });
    expect(updates.at(-1)).toEqual({ task_id: null });
  });
});
