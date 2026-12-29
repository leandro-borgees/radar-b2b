import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { KitComparison } from "@/app/s/[slug]/kit-comparison";
import { loadCatalog } from "@/modules/kits/catalog";
import { evaluateKit, type KitRequest } from "@/modules/kits/configure";
import { planImport } from "@/modules/kits/enrich";
import { checkFloor } from "@/modules/kits/import-floor";
import { isOption, productOption, NO_EXTRAS } from "@/modules/sales/briefing";
import { originOf, reviseOrigins, type Origins } from "@/modules/sales/origins";
import { createOptionVersion } from "@/modules/sales/quoting";
import { publicItems } from "@/modules/sales/pricing";
import { publicKits } from "@/modules/site/kit";
import { normalize } from "@/modules/site/landing";
import { submitQuote } from "@/modules/site/submit";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const rules = { min_margin_bps: 3000, art_days: 0, personalization_days: 0, shipping_days: 0, buffer_days: 0 };
const today = "2027-01-04";
const briefing = { quantity: 100, today, neededBy: null, rules, extras: NO_EXTRAS };
const request: KitRequest = { ...briefing, purpose: "", audience: "", budgetTotalCents: null, budgetUnitCents: null,
  categoryId: null, engraving: "", variant: "", size: 2 };

async function scene() {
  const pg = await freshDb();
  const db = pgClient(pg);
  const { ws } = await seedWorkspace(pg, "origem");
  const one = async (sql: string, p: unknown[] = []) => (await pg.query<{ id: string }>(sql, p)).rows[0]?.id;
  await one("insert into funnel_stages (workspace_id,name,position,kind) values ($1,'Novo',1,'open') returning id", [ws]);
  const product = async (name: string, price: number, cost: number | null) => {
    const id = await one("insert into products (workspace_id,slug,name,code,published) values ($1,$2,$2,$2,true) returning id", [ws, name]);
    await pg.query("insert into product_commercials (workspace_id,product_id,cost_cents,price_tiers,supplier_lead_days) values ($1,$2,$3,$4,5)",
      [ws, id, cost, JSON.stringify([{ min_quantity: 1, unit_price_cents: price }])]);
    return id;
  };
  const mug = await product("caneca", 1000, 500), pen = await product("caneta", 500, 100);
  const opp = await one("insert into opportunities (workspace_id,title,stage_id,signal,signal_reason) select $1,'O',id,'confirmed_interest','teste' from funnel_stages where workspace_id=$1 returning id", [ws]);
  const rule = (productId: string, bps: number, from: string | null = null) => pg.query(
    "insert into margin_policies (workspace_id,name,min_margin_bps,product_id,valid_from,approver) values ($1,'Caneca',$2,$3,$4,'owner')", [ws, bps, productId, from]);
  return { pg, db, ws, mug, pen, opp, rule };
}

describe("margem por produto e vigência no briefing e nos kits", () => {
  it("regra vigente vira motivo e mínimo exigido; fora da vigência não vale", async () => {
    const s = await scene();
    await s.rule(s.mug, 6000);
    await s.rule(s.pen, 9000, "2099-01-01");
    const products = await loadCatalog(s.db, s.ws);
    const kit = evaluateKit([{ product_id: s.mug, per_kit: 1 }, { product_id: s.pen, per_kit: 1 }], products, request);
    expect(kit.ok && kit.value.option.requiredBps).toBe(6000);
    // O piso gravado continua o geral: a alçada da regra é conferida à parte.
    expect(kit.ok && kit.value.option.minMarginBps).toBe(3000);
    // 60% de margem no total do kit: cumpre.
    expect(kit.ok && kit.value.option.reasons).toEqual([]);
    const alone = productOption(products.find((p) => p.id === s.mug)!, briefing, "");
    expect(isOption(alone) && alone.reasons.join()).toMatch(/regra "Caneca"/);
  });
});

describe("origem por item e campo (0064)", () => {
  async function draft(without0064 = false) {
    const s = await scene();
    if (without0064) await s.pg.exec("alter table quote_version_costs drop column value_origins");
    const option = productOption((await loadCatalog(s.db, s.ws)).find((p) => p.id === s.mug)!, briefing, "");
    if (!isOption(option)) throw new Error("opção inviável");
    const made = await createOptionVersion(s.db, { workspaceId: s.ws, opportunityId: s.opp, billedBy: "X", option, neededBy: null,
      freightCents: 0, discountCents: 0, today, quoteDays: 2 });
    expect("error" in made ? made.error : "").toBe("");
    const costs = (await s.pg.query<Record<string, unknown>>("select * from quote_version_costs")).rows[0];
    const version = (await s.pg.query<{ items: unknown }>("select items from quote_versions")).rows[0];
    return { option, costs, items: publicItems(version.items) };
  }

  it("grava a origem na linha interna de custos, nunca no item público", async () => {
    const { costs, items } = await draft();
    const origins = costs.value_origins as Origins;
    const found = originOf(items[0], origins);
    expect([found.from("unit_price_cents"), found.from("quantity"), found.from("description")]).toEqual(["catalogo", "digitado", "catalogo"]);
    expect(found.cost).toEqual({ from: "catalogo", unit_cost_cents: 500 });
    expect(origins.totals).toEqual({ supply_cents: "itens" });
    expect(Object.keys(items[0])).not.toEqual(expect.arrayContaining(["from", "cost"]));
  });

  it("sem a 0064 o rascunho sai como antes", async () => {
    const { costs } = await draft(true);
    expect(Number(costs.supply_cents)).toBe(50_000);
    expect(costs).not.toHaveProperty("value_origins");
  });

  it("edição à mão: o mudado é digitado, o igual mantém e o sem registro fica desconhecido", async () => {
    const { option } = await draft();
    const [item] = option.items;
    const edited = { ...item, unit_price_cents: 900 };
    const values = { supply_cents: 50_000 };
    const after = reviseOrigins({ items: option.items, values }, option.origins, { items: [edited], values: { ...values, freight_cents: 10 } }, true);
    const found = originOf(edited, after);
    expect([found.from("unit_price_cents"), found.from("description"), found.cost?.from]).toEqual(["digitado", "catalogo", "catalogo"]);
    expect(after.totals).toEqual({ supply_cents: "itens", freight_cents: "digitado" });
    // Rascunho antigo, sem registro: nada é inventado.
    const unknown = reviseOrigins({ items: option.items, values }, null, { items: option.items, values }, true);
    expect(originOf(item, unknown).from("unit_price_cents")).toBeUndefined();
    expect(unknown.totals).toEqual({});
    // Valor que mudou fora deste caminho não herda a origem antiga.
    expect(originOf(edited, option.origins).from("unit_price_cents")).toBeUndefined();
  });
});

describe("piso de margem na importação de preço", () => {
  const sheet = (rows: string[][]) => [["codigo", "faixas"], ...rows];
  it("aponta a linha abaixo do piso ou da regra; custo desconhecido não é zero", async () => {
    const s = await scene();
    const check = async (price: string) => {
      const products = await loadCatalog(s.db, s.ws);
      return checkFloor(planImport(sheet([["caneca", `1:${price}`]]), products).changes, products, rules, today)[0].floor;
    };
    expect(await check("6,00")).toEqual({ below: [expect.stringContaining("mínimo 30%")], unknown: false });
    expect(await check("8,00")).toEqual({ below: [], unknown: false });
    await s.rule(s.mug, 5000);
    expect((await check("8,00"))!.below).toEqual([expect.stringContaining("mínimo 50%")]);
    await s.pg.query("update product_commercials set cost_cents = null where product_id = $1", [s.mug]);
    expect(await check("0,01")).toEqual({ below: [], unknown: true });
  });
});

describe("comparação de kits na página pública", () => {
  it("lista só kits que podem ir ao ar, sem custo, e o pedido aceita o kit comparado", async () => {
    const s = await scene();
    const kit = async (name: string, items: object[]) => (await s.pg.query<{ id: string }>(
      "insert into kits (workspace_id,name,occasion,tier,items) values ($1,$2,'Evento','economy',$3) returning id",
      [s.ws, name, JSON.stringify(items)])).rows[0].id;
    const a = await kit("Kit A", [{ product_id: s.mug, per_kit: 1 }]);
    const b = await kit("Kit B", [{ product_id: s.mug, per_kit: 2 }, { product_id: s.pen, per_kit: 1 }]);
    const content = normalize({ kit_id: a, compare_kit_ids: [b, a, "lixo"] });
    expect(content.compare_kit_ids).toEqual([b, a]);
    const kits = await publicKits(s.db, s.ws, content);
    expect(kits.map((k) => k.name)).toEqual(["Kit A", "Kit B"]);
    expect(JSON.stringify(kits)).not.toMatch(/cost|margin|price|500/);
    const html = renderToStaticMarkup(createElement(KitComparison, { kits, base: "/s/x" }));
    expect(html).toContain("<caption");
    expect(html).toContain('scope="row"');
    expect(html).toContain("não incluído");
    expect(html).not.toMatch(/custo|margem|R\$/i);

    await s.pg.query("insert into landing_pages (workspace_id,slug,title,published,extras) values ($1,'p','P',true,$2)",
      [s.ws, JSON.stringify({ kit_id: a, compare_kit_ids: [b] })]);
    const sent = await submitQuote(s.db, { slug: "origem", page: "p", idempotency_key: crypto.randomUUID(), name: "Ana Souza",
      phone: "11 98888-7777", kit_interest: b }, null);
    expect("error" in sent ? sent.error : "").toBe("");
    const row = (await s.pg.query<{ origin: { landing_kit?: string } }>("select origin from quote_requests")).rows[0];
    expect(row.origin.landing_kit).toBe(b);
  });
});
