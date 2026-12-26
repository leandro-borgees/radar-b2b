import { describe, expect, it } from "vitest";
import { buildOptions, evaluateKit, parseRequest, type KitRequest } from "@/modules/kits/configure";
import { convertRecommendation, loadKitMetrics, saveRecommendation } from "@/modules/kits/recommendations";
import type { CatalogProduct } from "@/modules/kits/rules";
import { loadCatalog } from "@/modules/kits/catalog";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const rules = { min_margin_bps: 3000, art_days: 0, personalization_days: 0, shipping_days: 0, buffer_days: 0 };
const product = (id: string, category: string, price: number, cost: number, over: Partial<CatalogProduct> = {}, lead = 10): CatalogProduct => ({
  id, name: id, code: id, category_id: category, description: null, material: null, photos: [], variants: [],
  engraving_types: ["laser"], min_quantity: 1, available: true, ...over,
  commercial: { cost_cents: cost, price_tiers: [{ min_quantity: 1, unit_price_cents: price }], technique: null, supplier_lead_days: lead,
    art_days: null, personalization_days: null, freight_note: null, min_margin_bps: null, conditions: null, reviewed_at: null },
});
const catalog = [
  product("garrafa-simples", "g", 1000, 500), product("garrafa-inox", "g", 3000, 1500), product("garrafa-termica", "g", 6000, 3000),
  product("caneta", "c", 200, 100), product("caneta-metal", "c", 800, 400), product("caneta-luxo", "c", 2000, 1000),
  product("fora-de-linha", "c", 100, 50, { available: false }),
];
const req = (over: Partial<KitRequest> = {}): KitRequest => ({
  quantity: 200, today: "2027-01-04", neededBy: null, rules, purpose: "boas-vindas", audience: "colaboradores", budgetTotalCents: null,
  budgetUnitCents: null, categoryId: null, engraving: "", variant: "", size: 2,
  extras: { freightCents: 0, discountCents: 0, engravingCostCents: 0, packagingCostCents: 0, freightCostCents: 0 }, ...over,
});

describe("configurador de kits (200 colaboradores)", () => {
  it("gera até três opções com SKUs reais e cálculo conferido à mão", () => {
    const r = buildOptions(catalog, [], req());
    expect(r.options.map((o) => o.label)).toEqual(["Econômica", "Intermediária", "Premium"]);
    const [eco, , premium] = r.options;
    expect(eco.option.totalCents).toBe(200 * (1000 + 200));
    expect(eco.option.costCents).toBe(200 * (500 + 100));
    expect(eco.option.marginBps).toBe(5000);
    expect(eco.perKitCents).toBe(1200);
    expect(premium.option.totalCents).toBe(200 * (6000 + 2000));
    expect(r.options.flatMap((o) => o.items.map((i) => i.product_id))).not.toContain("fora-de-linha");
  });
  it("troca item e quantidade, marca gravação só onde existe", () => {
    const r = evaluateKit([{ product_id: "garrafa-inox", per_kit: 1 }, { product_id: "caneta", per_kit: 3 }], catalog,
      req({ quantity: 50, engraving: "laser" }));
    expect(r.ok && r.value.option.totalCents).toBe(50 * (3000 + 600));
    expect(r.ok && r.value.option.items.map((i) => i.engraving)).toEqual(["laser", "laser"]);
  });
  it("orçamento impossível: explica o menor valor possível e não dá desconto", () => {
    const r = buildOptions(catalog, [], req({ budgetUnitCents: 100 }));
    expect(r.options).toEqual([]);
    expect(r.notes.join(" ")).toMatch(/orçamento/i);
    expect(r.alternatives[0].perKitCents).toBe(200);
    expect(r.alternatives[0].option.items[0].unit_price_cents).toBe(200);
  });
  it("produto indisponível e prazo crítico ficam fora, com motivo", () => {
    const off = evaluateKit([{ product_id: "fora-de-linha", per_kit: 1 }], catalog, req());
    expect(!off.ok && off.problems.join()).toMatch(/indisponível/);
    const late = evaluateKit([{ product_id: "caneta", per_kit: 1 }], catalog, req({ neededBy: "2027-01-08" }));
    expect(!late.ok && late.problems.join()).toMatch(/não chega/);
    const none = buildOptions(catalog, [], req({ neededBy: "2027-01-08" }));
    expect(none.options).toEqual([]);
    expect(none.excluded.find((x) => x.title === "caneta")?.problems.join()).toMatch(/não chega/);
    const mixed = [product("lisa", "c", 100, 50, { engraving_types: [] }), product("gravavel", "c", 900, 400)];
    expect(buildOptions(mixed, [], req({ engraving: "laser", size: 1 })).options.length).toBeGreaterThan(0);
    const twice = evaluateKit([{ product_id: "caneta", per_kit: 1 }, { product_id: "caneta", per_kit: 2 }], catalog, req());
    expect(twice.ok).toBe(false);
  });
  it("lê o pedido da tela: valor ilegível é erro, vazio é não informado", () => {
    const get = (m: Record<string, string>) => (k: string) => m[k] ?? "";
    expect(parseRequest(get({ quantity: "200", budget_unit: "50,00" }), "2027-01-04", rules))
      .toMatchObject({ quantity: 200, budgetUnitCents: 5000, budgetTotalCents: null, extras: { packagingCostCents: null } });
    expect(() => parseRequest(get({ quantity: "0" }), "2027-01-04", rules)).toThrow();
    expect(() => parseRequest(get({ quantity: "2", budget_total: "abc" }), "2027-01-04", rules)).toThrow();
  });
});

describe("banco: recomendação, cotação e custo igual ao da venda", () => {
  async function scene() {
    const pg = await freshDb();
    const { ws, user } = await seedWorkspace(pg, "kits");
    await pg.query(`update workspaces set commercial_rules = $2 where id = $1`, [ws, JSON.stringify(rules)]);
    const one = async (sql: string, p: unknown[]) => (await pg.query<{ id: string }>(sql, p)).rows[0].id;
    await one("insert into funnel_stages (workspace_id,name,position,kind) values ($1,'Novo',1,'open') returning id", [ws]);
    const stage = await one("select id from funnel_stages where workspace_id = $1 order by position limit 1", [ws]);
    const opp = await one("insert into opportunities (workspace_id,title,stage_id,signal,signal_reason) values ($1,'o',$2,'observed_participation','t') returning id", [ws, stage]);
    for (const [name, price, cost] of [["Garrafa", 3000, 1500], ["Caneta", 200, 100]] as const) {
      const id = await one("insert into products (workspace_id,slug,name) values ($1,$2,$2) returning id", [ws, name]);
      await pg.query("insert into product_commercials (product_id,workspace_id,cost_cents,price_tiers,supplier_lead_days) values ($1,$2,$3,$4,5)",
        [id, ws, cost, JSON.stringify([{ min_quantity: 1, unit_price_cents: price }])]);
    }
    const db = pgClient(pg);
    const products = await loadCatalog(db, ws);
    const items = products.map((p) => ({ product_id: p.id, per_kit: 1 }));
    const input = { workspaceId: ws, opportunityId: opp, items, request: req(), billedBy: "Loja", quoteDays: 2 };
    return { pg, db, ws, user, opp, input };
  }

  it("salva no CRM, converte uma única vez e grava o mesmo custo/margem", async () => {
    const s = await scene();
    const saved = await saveRecommendation(s.db, s.input);
    const first = await convertRecommendation(s.db, s.input);
    expect(first).toMatchObject({ already: false });
    const again = await convertRecommendation(s.db, s.input);
    expect(again).toMatchObject({ already: true, quoteId: (first as { quoteId: string }).quoteId });
    const q = await s.pg.query("select v.total_cents::int t, c.supply_cents::int cost, c.margin_bps m from quote_versions v join quote_version_costs c on c.quote_version_id = v.id");
    expect(q.rows).toEqual([{ t: 640000, cost: 320000, m: 5000 }]);
    const recs = await s.pg.query<{ id: string; quote_id: string | null }>("select id, quote_id from kit_recommendations");
    expect(recs.rows).toEqual([{ id: (saved as { id: string }).id, quote_id: (first as { quoteId: string }).quoteId }]);
  });

  it("mudar gravação ou custo no mesmo dia não devolve o orçamento antigo", async () => {
    const s = await scene();
    await convertRecommendation(s.db, s.input);
    const changed = { ...s.input, request: req({ extras: { ...req().extras, packagingCostCents: 1000 } }) };
    expect(await convertRecommendation(s.db, changed)).not.toMatchObject({ already: true });
    expect((await s.pg.query("select 1 from kit_recommendations")).rows).toHaveLength(2);
  });

  it("reserva abandonada expira", async () => {
    const s = await scene();
    await saveRecommendation(s.db, s.input);
    await s.pg.query("update kit_recommendations set converting_at = now()");
    expect(await convertRecommendation(s.db, s.input)).toMatchObject({ error: expect.stringContaining("sendo convertida") });
    await s.pg.query("update kit_recommendations set converting_at = now() - interval '1 hour'");
    expect(await convertRecommendation(s.db, s.input)).toMatchObject({ already: false });
  });

  it("métricas separam recomendação de venda", async () => {
    const s = await scene();
    const r = await convertRecommendation(s.db, s.input);
    expect(await loadKitMetrics(s.db, s.ws)).toMatchObject({ recommended: 1, quoted: 1, sold: 0, ticketCents: null });
    const quoteId = (r as { quoteId: string }).quoteId;
    await s.pg.query("insert into funnel_stages (workspace_id,name,position,kind) values ($1,'Ganho',9,'won')", [s.ws]);
    await s.pg.query("update opportunities set won_at = now(), stage_id = (select id from funnel_stages where workspace_id = $1 and kind = 'won') where id = $2", [s.ws, s.opp]);
    // Outro orçamento aprovado na mesma oportunidade não é venda do kit.
    const other = (await s.pg.query<{ id: string }>("insert into quotes (workspace_id,opportunity_id,billed_by) values ($1,$2,'b') returning id", [s.ws, s.opp])).rows[0].id;
    await s.pg.query("insert into quote_versions (workspace_id,quote_id,version,status,total_cents,valid_until) values ($1,$2,1,'approved',100,'2099-01-01')", [s.ws, other]);
    expect(await loadKitMetrics(s.db, s.ws)).toMatchObject({ sold: 0 });
    await s.pg.query("update quote_versions set status = 'approved' where quote_id = $1", [quoteId]);
    expect(await loadKitMetrics(s.db, s.ws)).toMatchObject({ sold: 1, acceptanceBps: 10000, ticketCents: 640000, itemsPerOrder: 2, marginBps: 5000 });
    await s.pg.query("insert into revenue_exclusions (workspace_id,opportunity_id,reason) values ($1,$2,'test')", [s.ws, s.opp]);
    expect(await loadKitMetrics(s.db, s.ws)).toMatchObject({ sold: 0 });
  });

  it("sem a migração 0036 a cotação ainda sai pelo fluxo existente e salvar avisa", async () => {
    const s = await scene();
    await s.pg.exec("drop table kit_recommendations");
    expect(await saveRecommendation(s.db, s.input)).toMatchObject({ error: expect.stringContaining("0036") });
    expect(await convertRecommendation(s.db, s.input)).toMatchObject({ already: false });
    expect(await loadKitMetrics(s.db, s.ws)).toBeNull();
  });

  it("carteira protegida não vira cotação", async () => {
    const s = await scene();
    await s.pg.query("update opportunities set needs_triage = true where id = $1", [s.opp]);
    expect(await convertRecommendation(s.db, s.input)).toMatchObject({ error: expect.stringContaining("protegida") });
  });
});
