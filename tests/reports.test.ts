import { describe, expect, it } from "vitest";
import { csvCell, toCsv } from "@/modules/reports/csv";
import { fetchAll } from "@/modules/reports/fetch";
import { cohorts, periodResult, responseTimes, saleFrom, spendBy, type Opp, type Spend } from "@/modules/reports/metrics";

const tz = "America/Sao_Paulo";
const opp = (id: string, created: string, won: string | null, channel = "google_ads"): Opp =>
  ({ id, title: id, created_at: created, qualified_at: null, won_at: won, attributed_origin: { channel } });
const ad = (day: string, cost: number, extra: Partial<Spend> = {}): Spend => ({ channel: "google_search",
  campaign_external_id: "c", creative_key: "", day, currency: "BRL", cost_cents: cost, impressions: 0, clicks: 0, source: "api", ...extra });

describe("métricas", () => {
  const costs = { supply_cents: 300, engraving_cents: 100, other_direct_cents: 0, packaging_cents: 0, freight_cost_cents: 0 };
  it("venda líquida e custo", () => {
    expect(saleFrom("a", 1000, costs, [{ kind: "discount", amount_cents: 100 }, { kind: "realized_cost", amount_cents: 500 }]))
      .toMatchObject({ netCents: 900, costCents: 500 });
    expect(saleFrom("a", 1000, null, []).costCents).toBeNull();
  });
  const opps = [opp("a", "2026-10-10T12:00:00Z", "2026-11-05T12:00:00Z"), opp("b", "2026-11-02T12:00:00Z", "2026-11-20T12:00:00Z", "unknown")];
  const sales = new Map([["a", saleFrom("a", 1000, costs, [])], ["b", saleFrom("b", 2000, costs, [])]]);
  it("período conta pela data do ganho e separa sem atribuição", () => {
    expect(periodResult(opps, sales, { from: "2026-11-01", to: "2026-11-30" }, tz))
      .toMatchObject({ orders: 2, closedCents: 3000, marginCents: 2200, unattributedOrders: 1, unattributedCents: 2000 });
  });
  it("coorte não cruza a mídia de um mês com receita de outro", () => {
    const c = cohorts(opps, sales, [ad("2026-11-03", 250), ad("2026-10-03", 100)], { from: "2026-10-01", to: "2026-11-30" }, tz);
    expect(c.map((x) => [x.month, x.afterMediaCents])).toEqual([["2026-10", 500], ["2026-11", -250]]);
  });
  it("não calcula resultado após mídia se faltar custo de venda paga", () => {
    const c = cohorts(opps, new Map([["a", saleFrom("a", 1000, null, [])]]), [], { from: "2026-10-01", to: "2026-10-31" }, tz);
    expect(c[0].afterMediaCents).toBeNull();
  });
  it("mídia marca demo e ignora outra moeda", () => {
    expect(spendBy([ad("2026-11-01", 10, { source: "demo" }), ad("2026-11-01", 99, { currency: "USD" })], (r) => r.channel))
      .toEqual([expect.objectContaining({ costCents: 10, demo: true })]);
  });
  it("tempo de resposta", () => {
    const m = (c: string, direction: string, min: number) =>
      ({ conversation_id: c, direction, created_at: `2026-11-01T10:${String(min).padStart(2, "0")}:00Z` });
    expect(responseTimes([m("1", "in", 0), m("1", "note", 1), m("1", "out", 10), m("2", "in", 0)]))
      .toEqual({ answered: 1, unanswered: 1, medianMinutes: 10 });
  });
});

describe("exportação", () => {
  it("neutraliza fórmulas", () => {
    for (const v of ["=1+1", "+55", "-2", "@x", "\tx", "  =a"]) expect(csvCell(v).replace(/^"/, "").startsWith("'")).toBe(true);
    expect(csvCell('a;"b')).toBe('"a;""b"');
    expect(csvCell(-12.5)).toBe("-12,5");
    expect(toCsv([["a", "b"]])).toBe("\uFEFFa;b\r\n");
  });
  it("pagina além de 1000 linhas", async () => {
    const all = await fetchAll(async (from, to) => ({ data: Array.from({ length: 1500 }, (_, i) => i).slice(from, to + 1), error: null }));
    expect(all).toHaveLength(1500);
  });
});
