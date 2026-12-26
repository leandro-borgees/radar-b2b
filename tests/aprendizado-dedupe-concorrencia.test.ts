import { describe, expect, it } from "vitest";
import { enroll } from "@/modules/cadence/service";
import { changes, recommendations } from "@/modules/intel/competitors";
import { assignOpportunities, EXPERIMENT_COLS, type Experiment } from "@/modules/learning/experiments";
import { historyRates, sensitivity, scenario, type Fact } from "@/modules/learning/stats";
import { decideChange, restoreVersion, simulateWeights, versions, type ChangeRow } from "@/modules/learning/suggestions";
import { startReactivation } from "@/modules/reactivation/automation";
import { computeScore, rescoreLines } from "@/modules/scoring/score";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const obs = (id: string, price: number | null, at: string, title = "Caneca 300 ml") =>
  ({ id, competitor_id: "c", kind: "product" as const, title, price_cents: price, observed_at: at, source_url: "https://exemplo.invalid/" + id });

describe("concorrência", () => {
  it("histórico de mudanças e recomendação com a fonte", () => {
    const list = [obs("1", 2000, "2026-10-01"), obs("2", null, "2026-11-01"), obs("3", 1500, "2026-12-01", "caneca  300 ML"), obs("4", 900, "2026-12-02", "Squeeze")];
    expect(changes(list).map((c) => [c.type, c.before?.id ?? null, c.after.id])).toEqual([["new", null, "4"], ["price", "1", "3"]]);
    const price = recommendations(list, "2026-12-26").find((r) => r.text.includes("caiu"))!;
    expect(price.basis.map((o) => o.id)).toEqual(["1", "3"]);
    expect(price.text).toContain("aprovação");
  });
});

describe("simulador", () => {
  it("histórico só com amostra mínima; faixa envolve a base", () => {
    const facts = Array.from({ length: 40 }, (_, i) => ({ qualified: i < 20, proposal: i < 10, won: i < 5 }) as Fact);
    const h = historyRates(facts);
    expect(h.qualification).toMatchObject({ value: 50, n: 40 });
    expect(h.proposal).toBeNull();
    const r = sensitivity(scenario({ qualification: "50" }), h);
    expect(r.low.sales).toBeLessThan(r.base.sales);
    expect(r.high.sales).toBeGreaterThan(r.base.sales);
  });
  it("reaplica pesos sobre as linhas gravadas", () => {
    const s = computeScore({ signal: "quote_received", signalQuality: "high", segment: "Escolas", city: null, state: null, zone: null,
      neighborhood: null, enrichmentStatus: null, desiredDelivery: null, eventStart: null, viabilityNote: null,
      estimatedValueCents: null, contacts: [], blocks: [] }, { segments: ["Outro"] }, {}, "2026-12-26");
    expect(rescoreLines(s.lines, {})).toBe(s.score);
    expect(rescoreLines(s.lines, { intent: 100, icp: 0, timing: 0, value: 0, contact: 0, region: 0 })).toBe(100);
  });
});

describe("no banco", () => {
  it("um acompanhamento por contato, versões com rollback e experimento respeitando descadastro", async () => {
    const pg = await freshDb();
    const db = pgClient(pg);
    const { ws, user } = await seedWorkspace(pg, "apd");
    const insert = async (table: string, row: object) => {
      const r = await db.from(table).insert({ workspace_id: ws, ...row }).select("id").single();
      if (r.error) throw new Error(r.error.message);
      return (r.data as { id: string }).id;
    };
    const stage = await insert("funnel_stages", { name: "Entrada", position: 1 });
    const company = await insert("companies", { name: "Empresa Teste" });
    const contact = await insert("contacts", { source: "teste", company_id: company, name: "Ana", email: "ana@exemplo.invalid" });
    const out = await insert("contacts", { source: "teste", company_id: company, name: "Bia", email: "bia@exemplo.invalid", whatsapp_permission: "opted_out" });
    const opp = (contact_id: string, over: object = {}) => insert("opportunities",
      { stage_id: stage, company_id: company, contact_id, title: "T", signal_reason: "s", ...over });

    // Dedupe central
    const first = await opp(contact);
    const template = await insert("message_templates", { name: "m", body: "oi", kind: "provider_template", category: "marketing" });
    const automation = await insert("automations", { kind: "reactivation", template_id: template, enabled: true });
    await insert("sequences", { automation_id: automation, contact_id: contact, dedupe_key: "reactivation:x:1", next_at: new Date().toISOString() });
    const cadence = await insert("cadences", { name: "P", purpose: "prospecting", steps: [{ day: 0, channel: "email", title: "a" }] });
    const refused = await enroll(db, ws, { cadenceId: cadence, opportunityId: first, contactId: contact });
    expect(refused).toMatchObject({ ok: false, reason: expect.stringContaining("reativação") });
    expect(await startReactivation(db, ws, contact, "2")).toMatchObject({ started: false, reason: expect.stringContaining("reativação") });

    // Versões
    const old = { intent: 30, icp: 20, timing: 15, value: 15, contact: 15, region: 5 }, next = { ...old, intent: 50 };
    expect((await db.from("radar_settings").insert({ workspace_id: ws, score_weights: old })).error).toBeNull();
    const v1 = await insert("strategy_changes", { area: "score_weights", before: { score_weights: old }, after: { score_weights: next }, reason: "r", proposed_by: "t" });
    const rows = async () => (await db.from("strategy_changes").select("id,area,before,after,status,created_at").eq("workspace_id", ws)).data as ChangeRow[];
    const current = async () => (await db.from("radar_settings").select("score_weights").eq("workspace_id", ws).single()).data as { score_weights: typeof old };
    expect(versions(await rows(), await current())[0].state).toBe("rascunho");
    await decideChange(db, ws, v1, "applied", user);
    expect(versions(await rows(), await current())[0].state).toBe("vigente");
    const v2 = await insert("strategy_changes", { area: "score_weights", before: { score_weights: next }, after: { score_weights: { ...old, intent: 10 } }, reason: "r", proposed_by: "t" });
    await decideChange(db, ws, v2, "applied", user);
    expect(versions(await rows(), await current()).find((v) => v.id === v1)!.state).toBe("substituída");
    const restored = await restoreVersion(db, ws, v1, user, "t");
    expect((await current()).score_weights).toEqual(next);
    expect(versions(await rows(), await current()).find((v) => v.id === restored)).toMatchObject({ state: "vigente", number: 3 });
    expect((await simulateWeights(db, ws, old)).sample).toBe(0);

    // Experimento: elegibilidade, limite e período
    const experiment = async (name: string, config: object) => (await db.from("experiments").insert({ workspace_id: ws, name, hypothesis: "h",
      metric: "reply", variants: ["a", "b"], status: "running", started_at: "2026-01-01T00:00:00Z", result: { config } })
      .select(EXPERIMENT_COLS).single()).data as unknown as Experiment;
    await opp(out);
    const e = await experiment("e1", { days: 3650, maxAssignments: 1 });
    await opp(contact);
    expect(await assignOpportunities(db, ws, e)).toBe(1);
    await expect(assignOpportunities(db, ws, e)).rejects.toThrow(/Limite/);
    await expect(assignOpportunities(db, ws, await experiment("e2", { days: 1 }))).rejects.toThrow(/período/);
    const all = await experiment("e3", { days: 3650 });
    await db.from("experiments").update({ status: "stopped" }).eq("id", e.id);
    await assignOpportunities(db, ws, all);
    const blocked = (await db.from("opportunities").select("id").eq("contact_id", out)).data as { id: string }[];
    const taken = (await db.from("experiment_assignments").select("opportunity_id").eq("experiment_id", all.id)).data as { opportunity_id: string }[];
    expect(taken.length).toBeGreaterThan(0);
    expect(taken.map((t) => t.opportunity_id)).not.toContain(blocked[0].id);
    await pg.close();
  }, 60_000);
});
