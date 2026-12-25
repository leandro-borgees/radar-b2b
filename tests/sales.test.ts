import { describe, expect, it } from "vitest";
import { MB, readUpload, sniff, storagePath } from "@/modules/sales/files";
import { forecastDays, parseItems, priceQuote, publicItems, PUBLIC_VERSION_COLUMNS } from "@/modules/sales/pricing";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadCatalog } from "@/modules/kits/catalog";
import { approvalReasons, isOption, kitOption, NO_EXTRAS, productOption, rangeOptions, type Briefing } from "@/modules/sales/briefing";
import { createOptionVersion, marginFloor } from "@/modules/sales/quoting";
import { asUser, freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const costs = { supply_cents: 40000, engraving_cents: 10000, other_direct_cents: 0, packaging_cents: 5000, freight_cost_cents: 5000 };
const items = [{ description: "Garrafa", variant: "Azul", engraving: "Laser", quantity: 100, unit_price_cents: 1000 }];

describe("preço e margem", () => {
  it("calcula total, margem em bps e exigência de aprovação", () => {
    const base = { items, freightCents: 5000, discountCents: 5000, costs };
    expect(priceQuote({ ...base, minMarginBps: 3000 })).toMatchObject({ total: 100000, cost: 60000, marginBps: 4000, needsApproval: false });
    expect(priceQuote({ ...base, minMarginBps: 4001 }).needsApproval).toBe(true);
  });
  it("trata total zero e desconto excessivo", () => {
    expect(priceQuote({ items: [], freightCents: 0, discountCents: 0, costs, minMarginBps: 0 }).needsApproval).toBe(true);
    expect(() => priceQuote({ items, freightCents: 0, discountCents: 100001, costs, minMarginBps: 0 })).toThrow();
  });
  it("lê as linhas em centavos e recusa quantidade inválida", () => {
    const form: Record<string, string> = { item_desc_0: "Copo", item_qty_0: "10", item_price_0: "1.234,56" };
    expect(parseItems((n) => form[n] ?? "", 3)).toEqual([{ description: "Copo", variant: "", engraving: "", quantity: 10, unit_price_cents: 123456 }]);
    expect(() => parseItems((n) => ({ ...form, item_qty_0: "0" })[n] ?? "", 1)).toThrow();
  });
  it("não expõe custo na versão pública", () => {
    const [item] = publicItems([{ ...items[0], unit_cost_cents: 1, margin_bps: 2 }]);
    expect(Object.keys(item).sort()).toEqual(["description", "engraving", "quantity", "unit_price_cents", "variant"]);
    expect(PUBLIC_VERSION_COLUMNS).not.toMatch(/cost|margin|\*/);
  });
  it("soma os prazos da regra comercial", () => {
    expect(forecastDays({ art_days: 3, supply_days: 7, personalization_days: 5, shipping_days: 5, buffer_days: 2, quote_days: 2 })).toBe(22);
  });
});

describe("upload", () => {
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0];
  const file = (bytes: number[], name = "a.png") => new File([new Uint8Array(bytes)], name, { type: "image/png" });
  it("decide o tipo pelos bytes, não pelo nome", async () => {
    expect(sniff(new Uint8Array(png))).toBe("image/png");
    expect(sniff(new TextEncoder().encode("%PDF-1.7"))).toBe("application/pdf");
    expect(await readUpload(file([...new TextEncoder().encode("<svg onload=x>")]), MB)).toHaveProperty("error");
  });
  it("limita tamanho e tipos permitidos", async () => {
    expect(await readUpload(file(png), 4)).toHaveProperty("error");
    expect(await readUpload(file([...new TextEncoder().encode("%PDF-1.7")]), MB, ["image/png"])).toHaveProperty("error");
    expect(await readUpload(file(png, "../../x<>.png"), MB)).toMatchObject({ mime: "image/png", name: ".._.._x__.png" });
  });
  it("monta o caminho começando pelo workspace", () => {
    expect(storagePath("ws1", "art", "q1", "image/jpeg", "id")).toBe("ws1/art/q1/id.jpg");
  });
});

describe("briefing -> opções -> versão", () => {
  const rules = { min_margin_bps: 3000, art_days: 3, personalization_days: 5, shipping_days: 5, buffer_days: 2 };
  const briefing: Briefing = { quantity: 100, today: "2027-01-01", neededBy: null, rules, extras: NO_EXTRAS };

  it("exige a gestão por margem ou prazo", () => {
    const base = { priced: { total: 100, marginBps: 4000 }, minMarginBps: 3000, deliveryEstimate: "2027-01-23", today: "2027-01-01" };
    expect(approvalReasons(base)).toEqual([]);
    expect(approvalReasons({ ...base, minMarginBps: 5000 })).toHaveLength(1);
    expect(approvalReasons({ ...base, neededBy: "2027-01-20" })).toEqual(["entrega depois da data pedida"]);
    expect(approvalReasons({ ...base, deliveryEstimate: null, neededBy: "2027-02-01" })).toHaveLength(1);
    expect(approvalReasons({ ...base, leadDays: 30 })).toEqual(["entrega antes do prazo de produção"]);
  });

  it("o prazo de produção conta da criação da versão, não do dia da publicação", () => {
    const base = { priced: { total: 100, marginBps: 4000 }, minMarginBps: 3000, deliveryEstimate: "2027-01-23", leadDays: 22 };
    expect(approvalReasons({ ...base, today: "2027-01-01" })).toEqual([]);
    expect(approvalReasons({ ...base, today: "2027-01-02" })).toHaveLength(1);
  });

  it("desconto excessivo derruba só a opção", () => {
    const p = {
      id: "a", name: "A", code: null, category_id: null, description: null, material: null, photos: [], variants: [], engraving_types: [],
      min_quantity: 1, available: true, commercial: {
        cost_cents: 1, price_tiers: [{ min_quantity: 1, unit_price_cents: 10 }], technique: null, supplier_lead_days: 1, art_days: null,
        personalization_days: null, freight_note: null, min_margin_bps: null, conditions: null, reviewed_at: null,
      },
    };
    const extras = { ...NO_EXTRAS, discountCents: 100000 };
    expect(productOption(p, { ...briefing, extras }, "")).toHaveProperty("problems");
  });

  it("gera rascunho com custos congelados e o banco trava a exceção", async () => {
    const pg = await freshDb();
    const pending = join(__dirname, "..", "supabase", "pending", "e2.sql");
    if (existsSync(pending)) await pg.exec(readFileSync(pending, "utf8"));
    const { ws, user } = await seedWorkspace(pg, "cotacao", "sales");
    const db = pgClient(pg);
    const one = async (sql: string, params: unknown[] = []) => (await pg.query<{ id: string }>(sql, params)).rows[0].id;
    const add = async (name: string, price: number, extra: { cost?: number | null; margin?: number } = {}) => {
      const id = await one("insert into products (workspace_id, slug, name) values ($1,$2,$2) returning id", [ws, name]);
      await pg.query(`insert into product_commercials (workspace_id, product_id, cost_cents, price_tiers, supplier_lead_days, min_margin_bps)
        values ($1,$2,$3,$4,7,$5)`, [ws, id, extra.cost === undefined ? 400 : extra.cost,
        JSON.stringify([{ min_quantity: 50, unit_price_cents: price }]), extra.margin ?? null]);
      return id;
    };
    const bottle = await add("Garrafa", 1000, { margin: 7000 });
    await add("Caneta", 800);
    await add("Mochila", 5000);
    await add("Sem custo", 100, { cost: null });
    const catalog = await loadCatalog(db, ws);

    expect(rangeOptions(catalog, briefing, null).map((o) => [o.label, o.title]))
      .toEqual([["Econômica", "Caneta"], ["Intermediária", "Garrafa"], ["Premium", "Mochila"]]);
    expect(productOption(catalog.find((p) => p.name === "Sem custo")!, briefing, "")).toMatchObject({ problems: ["custo não informado"] });
    const kit = kitOption({ id: "k", name: "Kit", occasion: "Natal", tier: "economy", active: true, items: [{ product_id: bottle, per_kit: 2 }] },
      catalog, briefing, "");
    expect(kit).toMatchObject({ totalCents: 200000, costCents: 80000, minMarginBps: 7000 });

    const option = productOption(catalog.find((p) => p.id === bottle)!, { ...briefing, neededBy: "2027-01-10" }, "");
    if (!isOption(option)) throw new Error("opção inviável");
    // margem 60% abaixo do mínimo do produto (70%) e entrega depois da data pedida
    expect(option.reasons).toEqual(["margem abaixo do mínimo", "entrega depois da data pedida"]);
    expect(option.missingCosts).toHaveLength(3);

    const stage = await one("insert into funnel_stages (workspace_id, name, position) values ($1,'Teste',99) returning id", [ws]);
    const opportunity = await one("insert into opportunities (workspace_id, stage_id, title, signal_reason) values ($1,$2,'Teste','indicação') returning id", [ws, stage]);
    const input = {
      workspaceId: ws, opportunityId: opportunity, billedBy: "Loja", option, neededBy: "2027-01-10",
      freightCents: 0, discountCents: 0, today: "2027-01-01", quoteDays: 2,
    };
    const result = await createOptionVersion(db, input);
    if ("error" in result) throw new Error(result.error);
    const saved = (await pg.query(`select c.supply_cents::int supply, c.min_margin_bps, c.lead_days, v.total_cents::int total, v.status, v.needs_margin_approval
      from quote_versions v join quote_version_costs c on c.quote_version_id = v.id where v.id = $1`, [result.versionId])).rows[0];
    expect(saved).toEqual({ supply: 40000, min_margin_bps: 7000, lead_days: 22, total: 100000, status: "draft", needs_margin_approval: true });
    expect(await createOptionVersion(db, input)).toMatchObject({ error: expect.stringContaining("rascunho aberto") });
    // Outro faturamento abre outro orçamento; aprovado não é sobrescrito.
    const other = await createOptionVersion(db, { ...input, billedBy: "Outra" });
    expect(other).not.toMatchObject({ quoteId: result.quoteId });
    await pg.query("update quote_versions set status='approved' where id=$1", [(other as { versionId: string }).versionId]);
    const again = await createOptionVersion(db, { ...input, billedBy: "Outra" });
    expect(again).toHaveProperty("versionId");
    expect((again as { quoteId: string }).quoteId).not.toBe((other as { quoteId: string }).quoteId);

    // O piso gravado vale mesmo com o item renomeado; o do produto vale para rascunho manual.
    expect(await marginFloor(db, ws, [{ ...option.items[0], description: "outro" }], 3000, 7000)).toBe(7000);
    expect(await marginFloor(db, ws, option.items, 3000, null)).toBe(7000);

    await expect(asUser(pg, user, () => pg.query(
      "update quote_versions set status='published', supply_confirmed=true where id=$1", [result.versionId]))).rejects.toThrow(/aprova/);
    await pg.close();
  }, 60000);
});
