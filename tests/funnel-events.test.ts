import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { createQuoteDraft, loadCatalog } from "@/modules/attendance/service";
import { recommend } from "@/modules/attendance/rules";
import { loadCatalog as commercialCatalog } from "@/modules/kits/catalog";
import { journeys, loadFunnelEvents, stageTimes, TRANSITIONS } from "@/modules/reports/events";
import { cleanInputs, goalPlan, listScenarios, saveScenario } from "@/modules/reports/scenarios";
import { rangeOptions, NO_EXTRAS, stockWarnings } from "@/modules/sales/briefing";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

let pg: PGlite, db: SupabaseClient, ws: string;
const stage: Record<string, string> = {};
const id = async (sql: string, p: unknown[]) => (await pg.query<{ id: string }>(`${sql} returning id`, p)).rows[0].id;

beforeAll(async () => {
  pg = await freshDb();
  db = pgClient(pg);
  ws = (await seedWorkspace(pg, "funil-ev")).ws;
  for (const [i, [name, kind]] of [["Oportunidade", "open"], ["Negociação", "open"], ["Ganha", "won"], ["Perdida", "lost"]].entries()) {
    stage[name] = await id("insert into funnel_stages (workspace_id, name, position, kind) values ($1,$2,$3,$4)", [ws, name, i + 1, kind]);
  }
});

const opp = (title: string, stageName: string, extra: Record<string, unknown> = {}) => {
  const row = { workspace_id: ws, stage_id: stage[stageName], title, signal_reason: "t", created_at: "2026-10-01T12:00:00Z", ...extra };
  return id(`insert into opportunities (${Object.keys(row)}) values (${Object.keys(row).map((_, i) => `$${i + 1}`)})`, Object.values(row));
};
const activity = (o: string, body: string, at: string) =>
  pg.query("insert into activities (workspace_id, opportunity_id, kind, body, occurred_at) values ($1,$2,'stage',$3,$4)", [ws, o, body, at]);

describe("eventos canônicos do funil", () => {
  it("deriva do histórico sem inventar datas, marca teste e mede tempos", async () => {
    const won = await opp("ganha", "Ganha", { inbound_at: "2026-10-01T13:00:00Z", qualified_at: "2026-10-02T12:00:00Z", won_at: "2026-10-11T12:00:00Z" });
    const quote = await id("insert into quotes (workspace_id, opportunity_id, billed_by, created_at) values ($1,$2,'x','2026-10-03T12:00:00Z')", [ws, won]);
    await pg.query(`insert into quote_versions (workspace_id, quote_id, version, items, status, published_at, valid_until, total_cents)
      values ($1,$2,1,'[]','published','2026-10-05T12:00:00Z','2026-10-30',100)`, [ws, quote]);
    const undated = await opp("perda sem histórico", "Perdida", { loss_reason: "preço" });
    const back = await opp("reaberta", "Negociação");
    await activity(back, "Perdida", "2026-10-02T12:00:00Z");
    await activity(back, "Negociação", "2026-10-04T12:00:00Z");
    const test = await opp("teste", "Ganha", { won_at: "2026-10-02T12:00:00Z" });
    await pg.query("insert into revenue_exclusions (workspace_id, opportunity_id, reason) values ($1,$2,'test')", [ws, test]);

    const events = await loadFunnelEvents(db, ws, { from: "2026-01-01", to: "2026-12-31", timezone: "America/Sao_Paulo" });
    const of = (o: string) => Object.fromEntries(events.filter((e) => e.opportunityId === o).map((e) => [e.stage, e.at]));
    expect(of(won)).toMatchObject({ contact: "2026-10-01T13:00:00.000Z", reply: "2026-10-01T13:00:00.000Z",
      quote: "2026-10-03T12:00:00.000Z", proposal: "2026-10-05T12:00:00.000Z", order: "2026-10-11T12:00:00.000Z" });
    expect(of(undated)).toMatchObject({ lost: null });
    expect(of(back)).toMatchObject({ negotiation: "2026-10-04T12:00:00.000Z", reopened: "2026-10-04T12:00:00.000Z", lost: "2026-10-02T12:00:00.000Z" });
    expect(events.find((e) => e.opportunityId === back && e.stage === "lost")?.superseded).toBe(true);
    // Quem chegou chamando fica fora de "contato → resposta".
    const reply = TRANSITIONS.find((t) => t.stage === "Contato → resposta")!;
    expect(reply.eligible(of(won))).toBe(false);
    const asked = { outbound: "2026-10-01T00:00:00Z" };
    expect([reply.eligible(asked), reply.passed(asked), reply.passed({ ...asked, reply: "2026-10-02T00:00:00Z" })]).toEqual([true, false, true]);
    expect(events.filter((e) => e.opportunityId === test).every((e) => e.excluded === "test")).toBe(true);
    expect(new Set(events.map((e) => e.id)).size).toBe(events.length);
    expect(journeys(events)).toHaveLength(3);
    expect(stageTimes(events, 30)).toMatchObject([{ medianDays: 4, n: 1, insufficient: true }, { medianDays: 10, n: 1 }]);
  });
});

describe("cenários salvos", () => {
  it("guarda só premissas, recalcula e recusa vazio", async () => {
    const values = { falta: "100000", ticket: "5000", lead: "30", pedido: "20", dias: "22", outra: "x", kind: "goal" };
    await saveScenario(db, ws, { name: "Base de novembro", kind: "goal", values, fromHistory: false });
    const [saved] = (await listScenarios(db, ws))!;
    expect(saved.inputs).toEqual({ falta: "100000", ticket: "5000", lead: "30", pedido: "20", dias: "22" });
    expect(goalPlan(saved.inputs)).toEqual({ orders: 20, proposals: 100, leads: 334, leadsPerDay: 16, proposalsPerDay: 5 });
    expect(goalPlan({})).toHaveProperty("error");
    expect(cleanInputs("weekly", { close: "25", novo_close: "30", base: "historico" })).toEqual({ close: "25", novo_close: "30" });
    await expect(saveScenario(db, ws, { name: "Vazio", kind: "goal", values: {}, fromHistory: false })).rejects.toThrow(/premissas/);
  });
});

describe("embalagem, serviço e estoque", () => {
  const product = async (name: string, kind: string, stock: number | null) => {
    const p = await id("insert into products (workspace_id, name, slug, published) values ($1,$2,$3,true)", [ws, name, name.toLowerCase().replace(/[^a-z]+/g, "-")]);
    await pg.query(`insert into product_commercials (product_id, workspace_id, cost_cents, price_tiers, supplier_lead_days)
      values ($1,$2,500,'[{"min_quantity":1,"unit_price_cents":1000}]',5)`, [p, ws]);
    await pg.query("insert into product_supply (product_id, workspace_id, kind, stock_quantity) values ($1,$2,$3,$4)", [p, ws, kind, stock]);
    return p;
  };

  it("não sugere embalagem ou serviço e avisa o estoque insuficiente no rascunho", async () => {
    const bottle = await product("Garrafa térmica", "product", 10);
    await product("Caixa para garrafa", "packaging", 100);
    await product("Montagem de garrafa", "service", null);
    const { catalog, kits } = await loadCatalog(db, ws);
    const rec = recommend(catalog, kits, {}, "quero garrafa térmica, caixa para garrafa e montagem");
    expect(rec.products.map((p) => p.name)).toEqual(["Garrafa térmica"]);
    const commercial = await commercialCatalog(db, ws);
    expect(rangeOptions(commercial, { quantity: 5, today: "2026-11-02", neededBy: null, rules: {}, extras: NO_EXTRAS }, null)
      .map((o) => o.title)).toEqual(["Garrafa térmica"]);
    expect(stockWarnings([{ product_id: bottle, quantity: 6 }, { product_id: bottle, quantity: 6 }], commercial))
      .toEqual(["Garrafa térmica: estoque insuficiente (10 un. informadas para 12 no orçamento)"]);

    const o = await opp("pedido grande", "Oportunidade");
    await pg.query("insert into lead_qualifications (workspace_id, opportunity_id, data) values ($1,$2,$3)",
      [ws, o, JSON.stringify({ fields: { quantity: { value: "50" } } })]);
    const draft = await createQuoteDraft(db, ws, { opportunityId: o, billedBy: "x", productIds: [bottle], timezone: "America/Sao_Paulo", rules: {} });
    expect(draft.warnings).toEqual([expect.stringContaining("estoque insuficiente (10 un.")]);
    expect((await pg.query("select 1 from activities where opportunity_id = $1 and body like 'Atenção%'", [o])).rows).toHaveLength(1);
  });
});
