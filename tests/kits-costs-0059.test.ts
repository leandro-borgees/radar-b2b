import { describe, expect, it } from "vitest";
import { loadCatalog } from "@/modules/kits/catalog";
import { parseCostTiers, unitCost, type SupplierCost } from "@/modules/kits/costs";
import { buildOptions, evaluateKit, parseRequest, type KitRequest } from "@/modules/kits/configure";
import { convertRecommendation } from "@/modules/kits/recommendations";
import { materialPdf } from "@/modules/materials/assets";
import { buildMaterial } from "@/modules/materials/templates";
import { realizedMargin } from "@/modules/production/finance";
import { sameSupply, writeCosts } from "@/modules/sales/quoting";
import { submitQuote } from "@/modules/site/submit";
import { publicKit } from "@/modules/site/kit";
import { normalize } from "@/modules/site/landing";
import { isObviousRobot } from "@/modules/site/robots-ua";
import { toCents } from "@/lib/format";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const rules = { min_margin_bps: 3000, art_days: 0, personalization_days: 0, shipping_days: 0, buffer_days: 0 };
const row = (supplier: string, version: number, min_quantity: number, cost_cents: number, preferred = false): SupplierCost =>
  ({ supplier, version, min_quantity, cost_cents, preferred, created_at: `2027-01-0${version}` });
const costed = (rows: SupplierCost[]) => ({ id: "p", commercial: { cost_cents: 999 }, supplierCosts: rows });
const req: KitRequest = {
  quantity: 100, today: "2027-01-04", neededBy: null, rules, purpose: "Integração", audience: "", budgetTotalCents: null, budgetUnitCents: null,
  categoryId: null, engraving: "", variant: "", size: 2,
  extras: { freightCents: 0, discountCents: 0, engravingCostCents: 0, packagingCostCents: 0, freightCostCents: 0 },
};

describe("custo por fornecedor, faixa e versão", () => {
  it("sem linhas vale o custo do produto; faixa não coberta é desconhecido, nunca zero", () => {
    expect(unitCost(costed([]), 10).cents).toBe(999);
    expect(unitCost(costed([row("a", 1, 100, 400)]), 50).cents).toBeNull();
  });
  it("vale a versão mais nova; sem preferencial, o maior custo aplicável", () => {
    const rows = [row("a", 1, 1, 900), row("a", 2, 1, 500), row("a", 2, 100, 400), row("b", 1, 1, 450)];
    expect(unitCost(costed(rows), 100)).toMatchObject({ cents: 450, source: { supplier: "b", version: 1 } });
    expect(unitCost(costed(rows), 10).cents).toBe(500);
    expect(unitCost(costed([...rows, row("a", 3, 1, 300, true)]), 100).source).toMatchObject({ supplier: "a", version: 3, unit_cost_cents: 300 });
  });
  it("lê as faixas digitadas e recusa o ilegível", () => {
    expect(parseCostTiers("1:5,00; 100:4,50", toCents)).toEqual([{ min_quantity: 1, cost_cents: 500 }, { min_quantity: 100, cost_cents: 450 }]);
    for (const bad of ["", "100", "100:abc", "0:1", "1:1; 1:2"]) expect(() => parseCostTiers(bad, toCents)).toThrow();
  });
});

async function scene(without0059 = false) {
  const pg = await freshDb();
  const db = pgClient(pg);
  const { ws, user } = await seedWorkspace(pg, "kits59");
  await pg.query("update workspaces set commercial_rules = $2 where id = $1", [ws, JSON.stringify(rules)]);
  const one = async (sql: string, p: unknown[] = []) => (await pg.query<{ id: string }>(sql, p)).rows[0]?.id;
  await one("insert into funnel_stages (workspace_id,name,position,kind) values ($1,'Novo',1,'open') returning id", [ws]);
  const product = async (name: string, price: number, cost: number) => {
    const id = await one("insert into products (workspace_id,slug,name,published) values ($1,$2,$2,true) returning id", [ws, name]);
    await pg.query(`insert into product_commercials (workspace_id,product_id,cost_cents,price_tiers,supplier_lead_days)
      values ($1,$2,$3,$4,5)`, [ws, id, cost, JSON.stringify([{ min_quantity: 1, unit_price_cents: price }])]);
    return id;
  };
  const mug = await product("caneca", 2000, 500), pen = await product("caneta", 500, 100), bag = await product("sacola", 900, 300);
  const opp = await one("insert into opportunities (workspace_id,title,stage_id,signal,signal_reason) select $1,'Kit',id,'confirmed_interest','teste' from funnel_stages where workspace_id=$1 returning id", [ws]);
  if (without0059) await pg.exec(`drop table product_supplier_costs, kit_compatibility; alter table quote_version_costs drop column cost_sources;
    alter table product_supply drop column quality_grade;`);
  return { pg, db, ws, user, mug, pen, bag, opp };
}

describe("banco (0059)", () => {
  it("custo do fornecedor entra no cálculo; par incompatível sai e a composição troca o item", async () => {
    const { pg, db, ws, mug, pen, bag } = await scene();
    await pg.query("insert into product_supplier_costs (workspace_id,product_id,supplier,version,min_quantity,cost_cents) values ($1,$2,'Fábrica',1,100,800)", [ws, mug]);
    await pg.query("insert into kit_compatibility (workspace_id,product_a,product_b,reason) values ($1,$2,$3,'não cabe na mesma caixa')", [ws, pen, mug]);
    const products = await loadCatalog(db, ws);
    const alone = evaluateKit([{ product_id: mug, per_kit: 1 }], products, req);
    expect(alone.ok && alone.value.option.costCents).toBe(100 * 800);
    expect(alone.ok && alone.value.option.costSources).toEqual([expect.objectContaining({ supplier: "Fábrica", version: 1 })]);
    const clash = evaluateKit([{ product_id: mug, per_kit: 1 }, { product_id: pen, per_kit: 1 }], products, req);
    expect(!clash.ok && clash.problems.join()).toMatch(/não combina.*mesma caixa/);
    const built = buildOptions(products, [], req);
    expect(built.options.length).toBeGreaterThan(0);
    for (const o of built.options) expect(o.items.map((i) => i.product_id)).not.toEqual(expect.arrayContaining([mug, pen]));
    // Kit salvo com item que passou a não combinar some da página pública.
    const kit = (await pg.query<{ id: string }>("insert into kits (workspace_id,name,occasion,tier,items) values ($1,'K','x','economy',$2) returning id",
      [ws, JSON.stringify([{ product_id: mug, per_kit: 1 }, { product_id: bag, per_kit: 2 }])])).rows[0].id;
    expect((await publicKit(db, ws, kit))?.items).toHaveLength(2);
    await pg.query("insert into kit_compatibility (workspace_id,product_a,product_b,reason) values ($1,$2,$3,'peso')", [ws, bag, mug]);
    expect(await publicKit(db, ws, kit)).toBeNull();
  });

  it("qualidade só pontua quando todos os itens têm nota cadastrada", async () => {
    const { pg, db, ws, mug, pen } = await scene();
    await pg.query("insert into product_supply (workspace_id,product_id,quality_grade) values ($1,$2,5)", [ws, mug]);
    const two = [{ product_id: mug, per_kit: 1 }, { product_id: pen, per_kit: 1 }];
    const partial = evaluateKit(two, await loadCatalog(db, ws), req);
    expect(partial.ok && partial.value.quality).toBeNull();
    await pg.query("insert into product_supply (workspace_id,product_id,quality_grade) values ($1,$2,3)", [ws, pen]);
    const full = evaluateKit(two, await loadCatalog(db, ws), req);
    expect(full.ok && full.value.quality).toBe(4);
  });

  it("recomendação guarda local de entrega e a cotação a origem do custo; sem a 0059 nada afrouxa", async () => {
    for (const without of [false, true]) {
      const { pg, db, ws, mug, opp } = await scene(without);
      if (!without) await pg.query("insert into product_supplier_costs (workspace_id,product_id,supplier,version,min_quantity,cost_cents) values ($1,$2,'F',1,1,700)", [ws, mug]);
      const request = { ...parseRequest((k) => ({ quantity: "100", delivery_place: "Santos/SP" })[k as "quantity"] ?? "", "2027-01-04", rules) };
      const made = await convertRecommendation(db, { workspaceId: ws, opportunityId: opp, items: [{ product_id: mug, per_kit: 1 }], request, billedBy: "X", quoteDays: 2 });
      expect("error" in made ? made.error : "").toBe("");
      const rec = (await pg.query<{ brief: { deliveryPlace: string } }>("select brief from kit_recommendations")).rows[0];
      expect(rec.brief.deliveryPlace).toBe("Santos/SP");
      const costs = (await pg.query<Record<string, unknown>>("select * from quote_version_costs")).rows[0];
      expect(Number(costs.supply_cents)).toBe(without ? 50_000 : 70_000);
      expect(costs.pending_costs).not.toBeNull();
      expect(costs.floor_bps).toBe(3000);
      // Coluna nova ausente não derruba pendência e piso.
      if (without) {
        await pg.query("delete from quote_version_costs");
        const again = await writeCosts(db, { ...costs, cost_sources: [] });
        expect(again.error).toBeNull();
        expect((await pg.query<{ floor_bps: number }>("select floor_bps from quote_version_costs")).rows[0].floor_bps).toBe(3000);
        expect((await loadCatalog(db, ws)).find((p) => p.id === mug)?.supplierCosts).toBeUndefined();
      } else expect(costs.cost_sources).toEqual([expect.objectContaining({ supplier: "F" })]);
    }
  });
});

describe("margem realizada, robôs, página e PDF", () => {
  it("só há margem realizada com custo realizado lançado", () => {
    expect(realizedMargin(10_000, [{ kind: "invoiced", amount_cents: 10_000 }])).toBeNull();
    expect(realizedMargin(10_000, [{ kind: "realized_cost", amount_cents: 6_000 }, { kind: "discount", amount_cents: 2_000 }]))
      .toMatchObject({ netCents: 8_000, marginCents: 2_000, marginBps: 2500, partial: false });
    expect(realizedMargin(10_000, [{ kind: "realized_cost", amount_cents: 500 }], 6_000)?.partial).toBe(true);
    const items = [{ product_id: "a", description: "a", variant: "", engraving: "", quantity: 10, unit_price_cents: 1 }];
    const stored = { supply_cents: 100, packaging_cents: 0, other_direct_cents: 30, fee_cents: 30 };
    expect(sameSupply(items, items, stored, { supply_cents: 100, packaging_cents: 0, other_direct_cents: 45 }, 45)).toBe(true);
    expect(sameSupply(items, items, stored, { supply_cents: 90, packaging_cents: 0, other_direct_cents: 45 }, 45)).toBe(false);
  });
  it("robô óbvio não conta; navegador de aplicativo conta", () => {
    for (const ua of ["", "Googlebot/2.1", "Slackbot-LinkExpanding 1.0", "facebookexternalhit/1.1", "Mozilla/5.0 HeadlessChrome/120", "curl/8.0"]) expect(isObviousRobot(ua)).toBe(true);
    for (const ua of ["Mozilla/5.0 (iPhone) Instagram 300.0", "Mozilla/5.0 (Linux; Android 12; CUBOT NOTE) Chrome/120", "Mozilla/5.0 (Linux; Android 14) [FBAN/FB4A]", "Mozilla/5.0 (Windows NT 10.0) Chrome/130 Safari/537.36"])
      expect(isObviousRobot(ua)).toBe(false);
  });
  it("kit faz parte da versão da página", () => {
    expect(normalize({}).kit_id).toBe("");
    expect(normalize({ kit_id: "lixo" }).kit_id).toBe("");
  });
  it("PDF do material leva logo e foto do catálogo da própria operação", async () => {
    const content = buildMaterial("kit_catalog", {
      today: "2027-01-04", events: [], brand: { name: "M", whatsapp: null, site: "https://x.invalid", logo: "ws/brand/l.jpg" },
      products: [{ name: "Caneca", description: null, material: null, min_quantity: 1, category: null, engraving_types: [], tiers: [], photo: "ws/products/c.jpg" }],
      kits: [{ name: "K", occasion: "x", tier: "economy", items: [{ name: "Caneca", per_kit: 1 }] }],
    });
    expect(content.photos).toEqual({ "1 x Caneca": "ws/products/c.jpg" });
    // JPEG mínimo: início, quadro SOF0 1x1 cinza e fim.
    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9]);
    const asked: string[] = [];
    const load = async (path: string) => { asked.push(path); return jpeg; };
    const pdf = Buffer.from(await materialPdf(null as never, "ws", content, load)).toString("latin1");
    expect(asked.sort()).toEqual(["ws/brand/l.jpg", "ws/products/c.jpg"]);
    expect(pdf.match(/\/Subtype \/Image/g)).toHaveLength(2);
    asked.length = 0;
    const other = Buffer.from(await materialPdf(null as never, "outra", content, load)).toString("latin1");
    expect(asked).toEqual([]);
    expect(other).not.toContain("/Subtype /Image");
  });
});

describe("kit no pedido do site", () => {
  it("só registra o kit marcado e ainda publicado", async () => {
    const { pg, db, ws, mug } = await scene();
    const kit = (await pg.query<{ id: string }>("insert into kits (workspace_id,name,occasion,tier,items) values ($1,'Boas-vindas','x','economy',$2) returning id",
      [ws, JSON.stringify([{ product_id: mug, per_kit: 2 }])])).rows[0].id;
    await pg.query("insert into landing_pages (workspace_id,slug,title,published,extras) values ($1,'p','Página',true,$2)", [ws, JSON.stringify({ kit_id: kit })]);
    const send = async (kit_interest?: string) => {
      const r = await submitQuote(db, { slug: "kits59", page: "p", idempotency_key: crypto.randomUUID(), name: "Ana Souza", phone: "11 98888-7777",
        ...(kit_interest ? { kit_interest } : {}) }, null);
      expect("error" in r ? r.error : "").toBe("");
      return (await pg.query<{ description: string; origin: { landing_kit?: string } }>(
        "select description,origin from quote_requests where protocol=$1", [(r as { protocol: string }).protocol])).rows[0];
    };
    const marked = await send(kit);
    expect(marked.description).toContain("Kit escolhido: Boas-vindas (2 x caneca)");
    expect(marked.origin.landing_kit).toBe(kit);
    for (const other of [undefined, crypto.randomUUID()]) expect((await send(other)).description).not.toContain("Kit escolhido");
  });
});
