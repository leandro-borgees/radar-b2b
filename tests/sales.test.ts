import { describe, expect, it } from "vitest";
import { MB, readUpload, sniff, storagePath } from "@/modules/sales/files";
import { forecastDays, parseItems, priceQuote, publicItems, PUBLIC_VERSION_COLUMNS } from "@/modules/sales/pricing";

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
