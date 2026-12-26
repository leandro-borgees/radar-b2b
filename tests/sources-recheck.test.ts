import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { recheckEvents, recheckSignals } from "@/modules/intel/recheck";
import { canonicalUrl, discoverFromHistory, discoverSources, registerSuggestions, reviewSuggestion } from "@/modules/intel/sources";
import type { SearchDeps } from "@/modules/intel/web-search";
import { BlockedError } from "@/modules/radar/net";
import { saveSignals } from "@/modules/signals/service";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

let pg: PGlite, db: SupabaseClient, n = 0;
beforeAll(async () => { pg = await freshDb(); db = pgClient(pg); });
const seed = () => seedWorkspace(pg, `s${++n}`);
const q = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;
const page = (text: string) => async (url: string) => ({ url, text });
const fail = (e: Error) => async () => { throw e; };

describe("fontes sugeridas", () => {
  it("não duplica o mesmo endereço, recusa rede social e URL local, e nasce desligada", async () => {
    const { ws } = await seed();
    const list = [{ url: "https://www.expo.com.br/agenda/?utm_source=x", reason: "r" }, { url: "http://expo.com.br/agenda", reason: "r" },
      { url: "https://instagram.com/p", reason: "r" }, { url: "http://127.0.0.1/a", reason: "r" }];
    expect(await registerSuggestions(db, ws, list, { get: page("ok") })).toBe(1);
    expect(await registerSuggestions(db, ws, list, { get: page("ok") })).toBe(0);
    expect(await q("select enabled, collection_allowed, health from signal_sources where workspace_id=$1", [ws]))
      .toEqual([{ enabled: false, collection_allowed: false, health: "never_run" }]);
    expect(canonicalUrl("https://WWW.a.com/x/#y")).toBe("a.com/x");
  });

  it("aprovar liga a mesma linha; rejeitada não volta; bloqueada não é aprovada", async () => {
    const { ws, user } = await seed();
    await registerSuggestions(db, ws, [{ url: "https://a.com.br/", reason: "r" }, { url: "https://b.com.br/", reason: "r" }], { get: page("ok") });
    await registerSuggestions(db, ws, [{ url: "https://c.com.br/", reason: "r" }], { get: fail(new BlockedError("robots")) });
    const ids = (await q<{ id: string }>("select id from signal_sources where workspace_id=$1 order by url", [ws])).map((r) => r.id);
    expect(await reviewSuggestion(db, ws, ids[0], "approve", user)).toEqual({ ok: true });
    expect(await reviewSuggestion(db, ws, ids[1], "reject", user)).toEqual({ ok: true });
    expect(await reviewSuggestion(db, ws, ids[2], "approve", user)).toHaveProperty("error");
    expect(await registerSuggestions(db, ws, [{ url: "https://b.com.br", reason: "r" }], { get: page("ok") })).toBe(0);
    expect((await q("select enabled from signal_sources where workspace_id=$1 order by url", [ws])).map((r) => r.enabled))
      .toEqual([true, false, false]);
  });

  it("descoberta só aceita endereço que a pesquisa devolveu, registra custo e não repete", async () => {
    const { ws } = await seed();
    const url = "https://centro.com.br/calendario";
    const reply = { stop_reason: "end_turn", usage: { input_tokens: 100, output_tokens: 10, server_tool_use: { web_search_requests: 1 } }, content: [
      { type: "web_search_tool_result", tool_use_id: "s", content: [{ type: "web_search_result", url, title: "Calendário" }] },
      { type: "text", text: JSON.stringify({ items: [{ url, category: "Centro de exposições", confidence: 70 }, { url: "https://inventada.com.br/x" }] }) },
    ] };
    const search: SearchDeps = { provider: "anthropic", model: "claude-sonnet-5-6", limit: 500_000, used: async () => 0, record: vi.fn(async () => {}),
      claude: { beta: { messages: { stream: () => ({ finalMessage: async () => reply as never }) } } } };
    const run = () => discoverSources({ db, workspaceId: ws, userId: null, search, get: page("ok") }, { regions: ["Barueri"] });
    expect(await run()).toEqual({ added: 1 });
    expect(await run()).toEqual({ added: 0 });
    expect(await q("select url from signal_sources where workspace_id=$1", [ws])).toEqual([{ url }]);
    expect(await q("select added from research_runs where workspace_id=$1 and cost_micros > 0 order by added", [ws])).toEqual([{ added: 0 }, { added: 1 }]);
    // Do histórico (sem IA): só sites que renderam empresa.
    await q(`update research_runs set results = '[{"url":"https://assoc.org.br/n","companies":["A"]}]' where workspace_id=$1`, [ws]);
    expect(await discoverFromHistory(db, ws, { get: page("ok") })).toBe(1);
  });
});

describe("reconsulta", () => {
  const signal = (companyName: string) => ({ kind: "exhibiting" as const, companyName, description: "Expõe na feira", occursOn: "2099-06-20",
    city: null, sourceName: "Feira", sourceUrl: `https://feira.com.br/${companyName}`, evidence: null, score: null });
  const later = (days: number) => ({ day: new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10),
    now: new Date(Date.now() + days * 86_400_000) });
  const status = async (ws: string) => (await q("select status from signals where workspace_id=$1", [ws]))[0].status;

  it("dado recente não é relido; cancelamento perto do nome vai para revisão", async () => {
    const { ws } = await seed();
    await saveSignals(db, ws, [signal("Alfa")]);
    const get = vi.fn(page("<p>Alfa teve a participação cancelada</p>"));
    expect(await recheckSignals(db, ws, { ...later(1), get })).toMatchObject({ checked: 0 });
    expect(await recheckSignals(db, ws, { ...later(20), get })).toMatchObject({ checked: 1, flagged: 1 });
    expect(await status(ws)).toBe("needs_review");
  });

  it("empresa que some da página é alteração; indisponível tenta até 3 vezes; 404 avisa na hora", async () => {
    const a = await seed(), b = await seed(), c = await seed();
    for (const s of [a, b, c]) await saveSignals(db, s.ws, [signal("Beta")]);
    await recheckSignals(db, a.ws, { ...later(20), get: page("Beta confirmada") });
    expect(await recheckSignals(db, a.ws, { ...later(40), get: page("lista nova") })).toMatchObject({ flagged: 1 });
    const down = fail(new Error("Resposta HTTP 500."));
    expect(await recheckSignals(db, b.ws, { ...later(20), get: down })).toMatchObject({ flagged: 0 });
    expect(await recheckSignals(db, b.ws, { ...later(21), get: down })).toMatchObject({ flagged: 0 });
    expect(await recheckSignals(db, b.ws, { ...later(22), get: down })).toMatchObject({ flagged: 1 });
    expect(await recheckSignals(db, c.ws, { ...later(20), get: fail(new Error("Resposta HTTP 404.")) })).toMatchObject({ flagged: 1 });
  });

  it("evento cancelado volta a estimado com aviso", async () => {
    const { ws } = await seed();
    await q(`insert into calendar_events (workspace_id,name,year,month,starts_on,source_name,source_url,date_status,verified_at)
      values ($1,'ABRIN',2027,4,'2027-04-04','Organizador','https://abrin.com.br/','confirmed','2026-12-01T00:00:00Z')`, [ws]);
    expect(await recheckEvents(db, ws, { day: "2026-12-26", get: page("A ABRIN foi adiada") })).toEqual({ checked: 1, flagged: 1 });
    expect(await q("select date_status, source_name from calendar_events where workspace_id=$1", [ws]))
      .toEqual([{ date_status: "estimated", source_name: expect.stringContaining("ALERTA") }]);
  });
});
