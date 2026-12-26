import { describe, expect, it } from "vitest";
import { assignOpportunities, EXPERIMENT_COLS, measureExperiment, type Experiment } from "@/modules/learning/experiments";
import { buildReport, lastPeriod, saveReport } from "@/modules/learning/report";
import { assignVariant, experimentResult, group, scenario, simulate, suggest, wilson, type Fact } from "@/modules/learning/stats";
import { decideChange } from "@/modules/learning/suggestions";
import { loadFacts } from "@/modules/learning/data";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const fact = (i: number, over: Partial<Fact>): Fact => ({ id: String(i), createdOn: "2026-01-01", qualified: false, proposal: false,
  won: false, lost: false, valueCents: null, aiAssisted: false, cohort: "2026-01", origin: null, segment: null, signal: null,
  scoreClass: null, product: null, region: null, owner: null, agent: null, skill: null, channel: null,
  source: null, campaign: null, leadTime: null, stage: null, strategy: null, experiment: null, ...over });

describe("estatística", () => {
  it("intervalo, amostra insuficiente e dados ausentes", () => {
    expect(wilson(0, 0)).toBeNull();
    const [lo, hi] = wilson(5, 10)!;
    expect(lo).toBeCloseTo(0.2366, 3);
    expect(hi).toBeCloseTo(0.7634, 3);
    const r = group([fact(1, { origin: "site", won: true }), fact(2, {})], (f) => f.origin);
    expect(r).toMatchObject({ total: 2, missing: 1, missingRate: 0.5 });
    expect(r.rows[0]).toMatchObject({ n: 1, won: 1, insufficient: true });
  });
  it("variante determinística e conclusão só sem sobreposição", () => {
    expect(assignVariant("e", 1, "o", ["a", "b"])).toBe(assignVariant("e", 1, "o", ["a", "b"]));
    const share = Array.from({ length: 1000 }, (_, i) => assignVariant("e", 1, `o${i}`, ["a", "b"])).filter((v) => v === "a").length;
    expect(share).toBeGreaterThan(420);
    expect(share).toBeLessThan(580);
    const runs = (variant: string, ok: number) => Array.from({ length: 40 }, (_, i) => ({ variant, success: i < ok }));
    expect(experimentResult(["a", "b"], [...runs("a", 30), ...runs("b", 4)], 30).winner).toBe("a");
    expect(experimentResult(["a", "b"], [...runs("a", 12), ...runs("b", 10)], 30).winner).toBeNull();
    expect(experimentResult(["a", "b"], runs("a", 1), 30).verdict).toMatch(/insuficiente/);
  });
  it("sugere apenas com amostra e de forma reproduzível", () => {
    expect(suggest([fact(1, { segment: "Escolas", won: true })], { segments: [] })).toEqual([]);
    const facts = Array.from({ length: 80 }, (_, i) => fact(i, { segment: i < 40 ? "Escolas" : "Outros", won: i < 30 }));
    const out = suggest(facts, { segments: [] });
    expect(out).toEqual(suggest(facts, { segments: [] }));
    expect(out[0]).toMatchObject({ area: "icp", after: { segments: ["Escolas"] } });
  });
  it("simulador separa contribuição de lucro", () => {
    const r = simulate(scenario({}));
    expect(r.sales).toBeCloseTo(2.01, 2);
    expect(r.revenue).toBeCloseTo(4020, 0);
    expect(r.contribution).toBeCloseTo(1206, 0);
    expect(simulate(scenario({ expenses: "2000", cac: "-5", close: "900" })).profit).toBeLessThan(5000);
    expect(scenario({ close: "900" }).close).toBe(100);
  });
  it("último período completo", () => {
    expect(lastPeriod("weekly", "2026-12-25")).toEqual({ from: "2026-12-14", to: "2026-12-20" });
    expect(lastPeriod("monthly", "2026-01-05")).toEqual({ from: "2025-12-01", to: "2025-12-31" });
  });
});

describe("no banco", () => {
  it("fatos sem futuro, relatório, experimento versionado e reversão", async () => {
    const pg = await freshDb();
    const db = pgClient(pg);
    const { ws, user } = await seedWorkspace(pg, "apr");
    const stage = (await db.from("funnel_stages").insert({ workspace_id: ws, name: "Entrada", position: 1, kind: "won" }).select("id").single()).data!.id;
    const opp = async (created: string, over: object = {}) => (await db.from("opportunities").insert({
      workspace_id: ws, stage_id: stage, title: "Teste", signal_reason: "teste", created_at: created, ...over }).select("id").single()).data!.id as string;
    await opp("2026-03-02T12:00:00Z", { won_at: "2026-05-01T12:00:00Z", score_class: "A", scored_at: "2026-05-02T12:00:00Z" });
    const at = (to: string) => loadFacts(db, ws, { from: "2026-03-01", to, timezone: "America/Sao_Paulo" });
    expect((await at("2026-03-31"))[0].won).toBe(false);
    expect((await at("2026-06-30"))[0]).toMatchObject({ won: true, scoreClass: null });

    const report = await buildReport(db, ws, { from: "2026-05-01", to: "2026-05-31", timezone: "America/Sao_Paulo" });
    expect(report.facts.find((f) => f.label === "Ganhas")?.value).toBe(1);
    expect(report.scenario).toMatch(/Sem base/);
    await saveReport(db, ws, "monthly", "2026-06-10", "America/Sao_Paulo");
    await saveReport(db, ws, "monthly", "2026-06-10", "America/Sao_Paulo");
    expect((await db.from("director_reports").select("id").eq("workspace_id", ws)).data).toHaveLength(1);

    const created = await db.from("experiments").insert({ workspace_id: ws, name: "Assunto", hypothesis: "h", metric: "won",
      variants: ["a", "b"], status: "running", started_at: "2026-06-01T00:00:00Z" }).select(EXPERIMENT_COLS).single();
    const e = created.data as unknown as Experiment;
    await opp("2026-06-02T12:00:00Z");
    expect(await assignOpportunities(db, ws, e)).toBe(1);
    expect(await assignOpportunities(db, ws, e)).toBe(0);
    expect((await measureExperiment(db, ws, e)).rows.reduce((t, r) => t + r.n, 0)).toBe(1);
    expect((await db.from("experiments").update({ metric: "reply" }).eq("id", e.id)).error).not.toBeNull();

    await db.from("radar_settings").insert({ workspace_id: ws, segments: ["Feiras"] });
    const change = (await db.from("strategy_changes").insert({ workspace_id: ws, area: "icp", before: { segments: ["Feiras"] },
      after: { segments: ["Feiras", "Escolas"] }, reason: "r", proposed_by: "regras" }).select("id").single()).data!.id as string;
    const segments = async () => (await db.from("radar_settings").select("segments").eq("workspace_id", ws).single()).data!.segments;
    await decideChange(db, ws, change, "applied", user);
    expect(await segments()).toEqual(["Feiras", "Escolas"]);
    await decideChange(db, ws, change, "reverted", user);
    expect(await segments()).toEqual(["Feiras"]);
    await pg.close();
  }, 60_000);
});
