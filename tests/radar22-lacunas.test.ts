import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { collectFromPage, collectFromSearch, latestSummary, pendingCandidates, reviewCandidate, summarize } from "@/modules/intel/competitor-watch";
import type { WebSearchProvider } from "@/modules/intel/web-search";
import { loadFacts } from "@/modules/learning/data";
import { decideChange, restoreVersion, versions, type ChangeRow } from "@/modules/learning/suggestions";
import { promptGuidance, readText, recordApplied, saveDraft } from "@/modules/learning/texts";
import { reserveMedia } from "@/modules/studio/media-quota";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

let pg: PGlite, ws: string, user: string;
const one = async (sql: string, p: unknown[] = []) => (await pg.query<Record<string, string>>(sql, p)).rows[0];
beforeAll(async () => {
  pg = await freshDb();
  ({ ws, user } = await seedWorkspace(pg, "lacunas"));
  await pg.query("insert into radar_settings (workspace_id) values ($1) on conflict do nothing", [ws]);
}, 60_000);

describe("cota de mídia", () => {
  it("é atômica em paralelo, devolve a vaga e respeita o mês", async () => {
    const db = pgClient(pg), now = new Date("2026-12-10T15:00:00Z");
    const all = await Promise.all(Array.from({ length: 6 }, () => reserveMedia(db, ws, "image", { daily: 2, monthly: 3 }, now)));
    const got = all.filter((r) => "release" in r) as { release: () => Promise<void> }[];
    expect(got).toHaveLength(2);
    await got[0].release();
    expect(await reserveMedia(db, ws, "image", { daily: 2, monthly: 3 }, now)).toHaveProperty("release");
    const next = new Date("2026-12-11T15:00:00Z");
    expect(await reserveMedia(db, ws, "image", { daily: 2, monthly: 3 }, next)).toHaveProperty("release");
    expect(await reserveMedia(db, ws, "image", { daily: 2, monthly: 3 }, next)).toEqual({ error: "Limite mensal de imagens atingido." });
  });
});

describe("textos versionados", () => {
  const rows = async () => (await pgClient(pg).from("strategy_changes").select("id,area,before,after,status,created_at").eq("workspace_id", ws)).data as ChangeRow[];

  it("rascunho não muda nada; aplicar, restaurar e proteção contra edição concorrente", async () => {
    const db = pgClient(pg);
    const draft = await saveDraft(db, ws, "prompt:copy", "Tom leve", "teste", "dono");
    expect(await promptGuidance(db, ws, "copy")).toBe("");
    await decideChange(db, ws, draft, "applied", user);
    expect(await promptGuidance(db, ws, "copy")).toContain("Tom leve");
    const second = await saveDraft(db, ws, "prompt:copy", "Tom formal", "teste", "dono");
    const stale = await saveDraft(db, ws, "prompt:copy", "Outro", "teste", "dono");
    await decideChange(db, ws, second, "applied", user);
    await expect(decideChange(db, ws, stale, "applied", user)).rejects.toThrow(/mudou/);
    const before = versions(await rows(), { "prompt:copy": "Tom formal" });
    const first = before.find((v) => v.id === draft)!;
    expect(first.state).toBe("substituída");
    await restoreVersion(db, ws, draft, user, "dono");
    expect(await readText(db, ws, "prompt:copy")).toBe("Tom leve");
  });

  it("edição direta de cadência guarda o original", async () => {
    const db = pgClient(pg);
    const { id } = await one(`insert into cadences (workspace_id,name,purpose,steps) values
      ($1,'P','prospecting','[{"day":0,"channel":"email","title":"A","template":"oi"}]') returning id`, [ws]);
    const key = `cadence:${id}` as const, before = await readText(db, ws, key);
    const after = [{ day: 2, channel: "email" as const, title: "B", template: "olá" }];
    await db.from("cadences").update({ steps: after }).eq("id", id);
    await recordApplied(db, ws, key, before, after, "gestão", user);
    const original = versions(await rows(), { [key]: after }).filter((v) => (v.after as { text_key?: string }).text_key === key)
      .find((v) => v.state === "substituída")!;
    await restoreVersion(db, ws, original.id, user, "dono");
    expect(await readText(db, ws, key)).toEqual(before);
  });
});

describe("concorrência assistida", () => {
  const html = "<html><body><ul><li>Caneca inox R$ 39,90</li></ul><script>R$ 1,00</script></body></html>";
  const transport = async (url: URL) => ({ status: url.pathname === "/robots.txt" ? 404 : 200, headers: { "content-type": "text/html" }, body: Buffer.from(html) });

  it("tudo vai para revisão, sem repetir, e o resumo cai nas regras sem chave", async () => {
    const db = pgClient(pg);
    const c = await one("insert into competitors (workspace_id,name,site_url) values ($1,'Xis','https://exemplo.com.br') returning id, name, site_url", [ws]) as never as { id: string; name: string; site_url: string };
    expect(await collectFromPage(db, ws, c, "https://outro.com", { transport })).toHaveProperty("error");
    expect(await collectFromPage(db, ws, c, c.site_url, { transport })).toMatchObject({ added: 1 });
    expect(await collectFromPage(db, ws, c, c.site_url, { transport })).toMatchObject({ added: 0, duplicates: 1 });
    const count = async () => Number((await one("select count(*) n from competitor_observations where workspace_id=$1", [ws])).n);
    expect(await count()).toBe(0);
    const search: WebSearchProvider = { name: "sim", search: async () => ({
      trace: { provider: "sim", model: "m", queries: [], searches: 1, inputTokens: 1, outputTokens: 1, costMicros: null,
        hits: [{ url: "https://exemplo.com.br/o", title: "o", publishedOn: null, quotes: ["Kit onboarding por R$ 80,00"] }] },
      text: JSON.stringify({ items: [
        { kind: "offer", title: "Kit onboarding", price: "R$ 80,00", url: "https://exemplo.com.br/o" },
        { kind: "price", title: "Inventado", price: "R$ 5,00", url: "https://nao-veio-na-busca.com" },
      ] }),
    }) };
    expect(await collectFromSearch(db, ws, c, search)).toMatchObject({ added: 1 });
    expect(await collectFromSearch(db, ws, c, null)).toHaveProperty("error");
    const pending = await pendingCandidates(db, ws);
    expect(pending).toHaveLength(2);
    await reviewCandidate(db, ws, pending[0].id, true);
    await expect(reviewCandidate(db, ws, pending[0].id, true)).rejects.toThrow(/pendente/);
    await reviewCandidate(db, ws, pending[1].id, false);
    expect(await count()).toBe(1);
    const summary = await summarize(db, ws, null, "2026-12-26");
    expect(summary.source).toBe("rules");
    expect((await latestSummary(db, ws))!.points.length).toBeGreaterThan(0);
  });
});

describe("recortes de relatório", () => {
  it("fonte, campanha, antecedência, etapa, estratégia e experimento", async () => {
    const db = pgClient(pg);
    const stage = await one("insert into funnel_stages (workspace_id,name,position) values ($1,'Entrada',99) returning id", [ws]);
    await pg.query(`insert into opportunities (workspace_id,stage_id,title,signal_reason,created_at,desired_delivery,attributed_origin)
      values ($1,$2,'o','r','2026-03-01T12:00:00Z','2026-03-20','{"channel":"site","utm_source":"google","utm_campaign":"brindes"}')`, [ws, stage.id]);
    const [f] = await loadFacts(db, ws, { from: "2026-01-01", to: "2026-12-01", timezone: "America/Sao_Paulo" });
    expect(f).toMatchObject({ source: "google", campaign: "brindes", leadTime: "15 a 30 dias", stage: "Entrada", strategy: null, experiment: null });
  });
});
