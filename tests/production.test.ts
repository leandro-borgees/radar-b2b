import { describe, expect, it } from "vitest";
import { summarize } from "@/modules/production/finance";
import { nextStatuses, productionSpec } from "@/modules/production/flow";

describe("produção", () => {
  it("não leva preço ao parceiro", () => {
    const spec = productionSpec([{ description: "Copo", variant: "", engraving: "Silk", quantity: 5, unit_price_cents: 900 }]);
    expect(JSON.stringify(spec)).not.toMatch(/price|cents|900/);
  });
  it("controla transições e cancelamento", () => {
    expect(nextStatuses("quality_check")).toContain("rework");
    expect(nextStatuses("in_production", true)).not.toContain("cancelled");
    expect(nextStatuses("cancelled")).toEqual([]);
  });
});

describe("financeiro", () => {
  it("separa previsão, aprovado, produzido e recebido", () => {
    const versions = [
      { id: "a", quote_id: "1", status: "approved", total_cents: 1000 },
      { id: "b", quote_id: "2", status: "published", total_cents: 500 },
      { id: "c", quote_id: "3", status: "superseded", total_cents: 9999 },
    ];
    const entries = [{ quote_id: "1", kind: "invoiced", amount_cents: 1000 }, { quote_id: "1", kind: "received", amount_cents: 400 }];
    expect(summarize(versions, [{ quote_version_id: "a", status: "delivered" }], entries))
      .toMatchObject({ forecast: 500, approved: 1000, produced: 1000, received: 400, open: 600 });
  });
});
