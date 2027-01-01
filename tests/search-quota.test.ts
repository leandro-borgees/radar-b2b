import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { reserveSearch, searchQuota } from "@/modules/intel/quota";
import { runResearch } from "@/modules/intel/research";
import { anthropicWebSearch, type SearchDeps } from "@/modules/intel/web-search";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

let pg: PGlite, db: SupabaseClient, n = 0;
beforeAll(async () => { pg = await freshDb(); db = pgClient(pg); });
const workspace = async () => (await seedWorkspace(pg, `q${++n}`)).ws;
const day = "2026-12-26";

const reply = { stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5, server_tool_use: { web_search_requests: 1 } },
  content: [{ type: "text", text: '{"items":[]}' }] };
function deps(finalMessage: () => Promise<unknown>, over: Partial<SearchDeps> = {}): SearchDeps {
  return { provider: "anthropic", model: "claude-sonnet-5-6", limit: 500_000, used: async () => 0, record: vi.fn(async () => {}),
    claude: { beta: { messages: { stream: () => ({ finalMessage: finalMessage as never }) } } }, ...over };
}
const search = (d: SearchDeps) => anthropicWebSearch(d)!.search({ system: "s", prompt: "p", purpose: "x" });

describe("cota de pesquisa paga", () => {
  it("sem a tabela research_runs não chama a API", async () => {
    const stream = vi.fn(async () => reply);
    const missing = { from: () => {
      const q: Record<string, unknown> = { select: () => q, eq: () => q, gte: () => q, limit: () => q,
        then: (ok: (v: unknown) => unknown) => ok({ data: null, count: null, error: { code: "PGRST205", message: "no table" } }) };
      return q;
    } } as unknown as SupabaseClient;
    const r = await runResearch({ db: missing, workspaceId: "w", userId: null, today: day, search: deps(stream) }, "feiras em Barueri");
    expect(r).toHaveProperty("error", expect.stringContaining("0021"));
    expect(await searchQuota(missing, "w", () => day)()).toHaveProperty("error", expect.stringContaining("0021"));
    expect(stream).not.toHaveBeenCalled();
  });

  it("reservas simultâneas não passam do limite diário nem do mensal", async () => {
    const ws = await workspace();
    const many = (d = day) => Promise.all(Array.from({ length: 6 }, () => reserveSearch(db, ws, d, { daily: 2, monthly: 3 })));
    expect((await many()).filter((r) => "release" in r)).toHaveLength(2);
    const next = await many("2026-12-27");
    expect(next.filter((r) => "release" in r)).toHaveLength(1);
    expect(next.find((r) => "error" in r)).toHaveProperty("error", expect.stringContaining("mensal"));
  });

  it("a API só é chamada com vaga; falha sem cobrança devolve a vaga", async () => {
    const ws = await workspace();
    const quota = () => searchQuota(db, ws, () => day, { daily: 1, monthly: 9 });
    const boom = vi.fn(async () => { throw new Error("529"); });
    expect(await search(deps(boom, { quota: quota() }))).toHaveProperty("error");
    const ok = vi.fn(async () => reply);
    expect(await search(deps(ok, { quota: quota() }))).toHaveProperty("text");
    const blocked = vi.fn(async () => reply);
    expect(await search(deps(blocked, { quota: quota() }))).toHaveProperty("error", expect.stringContaining("Cota diária"));
    expect(blocked).not.toHaveBeenCalled();
  });

  it("falha ao reservar (banco fora) bloqueia a chamada", async () => {
    const stream = vi.fn(async () => reply);
    expect(await search(deps(stream, { quota: async () => { throw new Error("banco"); } }))).toHaveProperty("error");
    expect(stream).not.toHaveBeenCalled();
  });

  it("dailyOverride amplia a cota só deste workspace, sem afetar outro nem o limite mensal (pedido do dono, 01/01/2027)", async () => {
    const ws = await workspace();
    const outro = await workspace();
    const override = () => Promise.resolve(3);
    const many = () => Promise.all(Array.from({ length: 5 }, () =>
      searchQuota(db, ws, () => day, { daily: 1, monthly: 9 }, override)()));
    expect((await many()).filter((r) => "release" in r)).toHaveLength(3);
    // outro workspace continua no limite original (1), mesmo dia — o override não vaza para ele.
    const semOverride = await searchQuota(db, outro, () => day, { daily: 1, monthly: 9 })();
    expect(semOverride).toHaveProperty("release");
    expect(await searchQuota(db, outro, () => day, { daily: 1, monthly: 9 })()).toHaveProperty("error", expect.stringContaining("Cota diária"));
  });

  it("dailyOverride ausente/indefinido não altera o limite padrão informado", async () => {
    const ws = await workspace();
    const semOverride = () => Promise.resolve(undefined);
    const quota = () => searchQuota(db, ws, () => day, { daily: 2, monthly: 9 }, semOverride);
    expect((await Promise.all(Array.from({ length: 4 }, () => quota()()))).filter((r) => "release" in r)).toHaveLength(2);
  });
});
