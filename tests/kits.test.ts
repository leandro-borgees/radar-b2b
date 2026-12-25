import { describe, expect, it } from "vitest";
import { gaps, optionalBps, optionalCents, parseTiers, planImport } from "@/modules/kits/enrich";
import { kitViability, leadDays, tierPrice, viability, type CatalogProduct, type Commercial } from "@/modules/kits/rules";
import { canvasSize, logoBox } from "@/modules/sales/mockup";

const rules = { min_margin_bps: 3000, art_days: 3, personalization_days: 5, shipping_days: 5, buffer_days: 2 };
const commercial: Commercial = {
  cost_cents: 400, price_tiers: [{ min_quantity: 50, unit_price_cents: 1000 }, { min_quantity: 100, unit_price_cents: 900 }],
  technique: null, supplier_lead_days: 7, art_days: null, personalization_days: null, freight_note: null,
  min_margin_bps: null, conditions: null, reviewed_at: null,
};
const product = (over: Partial<CatalogProduct> = {}): CatalogProduct => ({
  id: "a", name: "Garrafa", code: "G1", category_id: null, description: null, material: null, photos: ["f"], variants: [],
  engraving_types: [], min_quantity: 30, available: true, commercial, ...over,
});
const when = { quantity: 100, today: "2027-01-01", rules };

describe("preço, prazo e viabilidade", () => {
  it("usa a maior faixa alcançada e não cria preço abaixo da primeira", () => {
    expect([49, 50, 99, 100, 500].map((q) => tierPrice(commercial.price_tiers, q))).toEqual([null, 1000, 1000, 900, 900]);
  });
  it("soma prazos com a regra da operação e exige o do fornecedor", () => {
    expect(leadDays(commercial, rules)).toBe(22);
    expect(leadDays({ ...commercial, supplier_lead_days: null }, rules)).toBeNull();
  });
  it("lista os motivos e marca atraso", () => {
    expect(viability(product(), when)).toMatchObject({ problems: [], late: false, readyOn: "2027-01-23" });
    expect(viability(product(), { ...when, neededBy: "2027-01-22" }).late).toBe(true);
    expect(viability(product({ available: false, commercial: null }), { ...when, quantity: 10 }).problems).toHaveLength(4);
  });
  it("kit multiplica a quantidade e usa o prazo do item mais demorado", () => {
    const slow = product({ id: "b", name: "Agenda", commercial: { ...commercial, supplier_lead_days: 20 } });
    const items = [{ product_id: "a", per_kit: 2 }, { product_id: "b", per_kit: 1 }];
    expect(kitViability(items, [product(), slow], { ...when, quantity: 50 }))
      .toMatchObject({ viable: true, unitCents: 2 * 900 + 1000, lead: 35 });
    expect(kitViability(items, [product(), slow], { ...when, quantity: 50, neededBy: "2027-01-25" }).viable).toBe(false);
    expect(kitViability(items, [product()], when)).toMatchObject({ viable: false, unitCents: null });
    expect(kitViability([], [], when).viable).toBe(false);
  });
});

describe("enriquecimento e importação", () => {
  it("aponta pendências sem tratar o mínimo padrão como informado", () => {
    expect(gaps(product())).toEqual([]);
    expect(gaps(product({ photos: [], min_quantity: 1, commercial: null }))).toEqual(["photo", "price", "cost", "lead", "min"]);
    expect(gaps(product({ min_quantity: 1, commercial: { ...commercial, reviewed_at: "2027-01-01" } }))).toEqual([]);
  });
  it("vazio é não informado; ilegível é erro", () => {
    expect([optionalCents("", "x"), optionalCents("12.5", "x"), optionalCents("1.234,56", "x")]).toEqual([null, 1250, 123456]);
    expect(() => optionalCents("1.234", "x")).toThrow();
    expect(optionalBps("30,5%", "m")).toBe(3050);
    expect(() => optionalBps("101", "m")).toThrow();
    expect(parseTiers("100:10,50; 50:12")).toEqual([{ min_quantity: 50, unit_price_cents: 1200 }, { min_quantity: 100, unit_price_cents: 1050 }]);
    for (const bad of ["50", "50:0", "50:1;50:2"]) expect(() => parseTiers(bad)).toThrow();
  });
  it("só altera o que veio preenchido, pelo código, sem criar produto", () => {
    const { changes, errors } = planImport([
      ["Código", "Custo", "Faixas", "Material", "Margem mínima"],
      ["g1", "4,50", "", "Inox", ""], ["G1", "9", "", "", ""], ["X9", "1", "", "", ""], ["", "1", "", "", ""],
    ], [product()]);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ product: { material: "Inox" }, commercial: { cost_cents: 450 } });
    expect(changes[0].diff[1]).toEqual({ label: "Custo unitário", from: "4,00", to: "4,50" });
    expect(errors).toHaveLength(3);
  });
  it("ignora a linha inteira com valor inválido", () => {
    const result = planImport([["codigo", "material", "custo"], ["G1", "Inox", "abc"]], [product()]);
    expect(result).toMatchObject({ changes: [], errors: [expect.stringContaining("Custo")] });
    expect(() => planImport([["nome"], ["x"]], [])).toThrow();
  });
});

describe("geometria do mockup", () => {
  it("limita o tamanho e mantém a proporção do logo", () => {
    expect(canvasSize(3200, 1600)).toEqual({ width: 1600, height: 800 });
    expect(logoBox({ width: 1000, height: 1000 }, { width: 200, height: 100 }, { x: 50, y: 50, size: 20 }))
      .toEqual({ x: 400, y: 450, width: 200, height: 100 });
    expect(logoBox({ width: 1000, height: 1000 }, { width: 1, height: 1 }, { x: 50, y: 50, size: 500 }).width).toBe(800);
  });
});
