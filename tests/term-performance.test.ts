import { describe, expect, it } from "vitest";
import { LIBRARY, resolveTerm } from "@/modules/signals/prospecting-library";
import { aggregateTermPerformance } from "@/modules/signals/term-performance";

describe("aggregateTermPerformance", () => {
  it("agrega achados/salvos/duplicados/custo por termo, ligando pelo texto já resolvido na data da execução", () => {
    const good = LIBRARY[0];
    const bad = LIBRARY[1];
    const runs = [
      { request: resolveTerm(good, "2027-01-01"), found: 10, added: 8, duplicates: 2, cost_micros: 100_000, created_at: "2027-01-01T10:00:00Z" },
      { request: resolveTerm(good, "2027-02-01"), found: 5, added: 4, duplicates: 1, cost_micros: 90_000, created_at: "2027-02-01T10:00:00Z" },
      { request: resolveTerm(bad, "2027-01-01"), found: 9, added: 0, duplicates: 9, cost_micros: 80_000, created_at: "2027-01-01T10:00:00Z" },
    ];
    const stats = aggregateTermPerformance(runs);
    expect(stats.find((s) => s.id === good.id)).toMatchObject({ queries: 2, found: 15, added: 12, duplicates: 3, costMicros: 190_000, yield: 6 });
    expect(stats.find((s) => s.id === bad.id)).toMatchObject({ queries: 1, added: 0, yield: 0 });
  });
  it("ordena do maior rendimento (salvos por consulta) para o menor", () => {
    const [a, b] = LIBRARY;
    const stats = aggregateTermPerformance([
      { request: resolveTerm(a, "2027-01-01"), found: 1, added: 1, duplicates: 0, cost_micros: 0, created_at: "2027-01-01T10:00:00Z" },
      { request: resolveTerm(b, "2027-01-01"), found: 1, added: 0, duplicates: 1, cost_micros: 0, created_at: "2027-01-01T10:00:00Z" },
    ]);
    expect(stats[0].id).toBe(a.id);
    expect(stats.at(-1)!.id).toBe(b.id);
  });
  it("execução com texto livre (fora da biblioteca) fica fora da agregação, sem erro", () => {
    expect(aggregateTermPerformance([{ request: "consulta digitada à mão", found: 1, added: 1, duplicates: 0, cost_micros: null, created_at: "2027-01-01T10:00:00Z" }])).toEqual([]);
  });
});
