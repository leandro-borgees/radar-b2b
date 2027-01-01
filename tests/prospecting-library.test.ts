import { describe, expect, it } from "vitest";
import { LIBRARY, pickTerms, resolveTerm } from "@/modules/signals/prospecting-library";

describe("biblioteca de termos", () => {
  it("resolve {mes} e {ano} a partir da data de hoje", () => {
    const term = { id: "x", front: "signal" as const, category: "feiras", priority: "alta" as const, template: 'nosso estande "{mes}" "{ano}"' };
    expect(resolveTerm(term, "2027-03-15")).toBe('nosso estande "março" "2027"');
  });

  it("template sem placeholder volta igual", () => {
    const term = { id: "y", front: "explicit" as const, category: "brindes", priority: "alta" as const, template: "procuro fornecedor de brindes" };
    expect(resolveTerm(term, "2027-03-15")).toBe("procuro fornecedor de brindes");
  });

  it("a biblioteca tem pelo menos 165 termos, nas duas frentes", () => {
    expect(LIBRARY.length).toBeGreaterThanOrEqual(165);
    expect(LIBRARY.some((t) => t.front === "explicit")).toBe(true);
    expect(LIBRARY.some((t) => t.front === "signal")).toBe(true);
  });

  it("pickTerms respeita orçamento, filtro de frente e exclusão", () => {
    const picked = pickTerms({ front: "explicit", budget: 5, exclude: new Set() });
    expect(picked).toHaveLength(5);
    expect(picked.every((t) => t.front === "explicit")).toBe(true);
  });

  it("pickTerms com front 'all' intercala as duas frentes", () => {
    const picked = pickTerms({ front: "all", budget: 4, exclude: new Set() });
    expect(new Set(picked.map((t) => t.front)).size).toBeGreaterThan(1);
  });

  it("pickTerms nunca repete um id excluído", () => {
    const [first] = pickTerms({ front: "all", budget: 1, exclude: new Set() });
    const rest = pickTerms({ front: "all", budget: LIBRARY.length, exclude: new Set([first.id]) });
    expect(rest.some((t) => t.id === first.id)).toBe(false);
  });

  it("pickTerms prioriza termos de prioridade alta antes de media e baixa", () => {
    const picked = pickTerms({ front: "signal", budget: LIBRARY.filter((t) => t.front === "signal").length, exclude: new Set() });
    const order = picked.map((t) => t.priority);
    const rank = { alta: 0, media: 1, baixa: 2 };
    for (let i = 1; i < order.length; i++) expect(rank[order[i]]).toBeGreaterThanOrEqual(rank[order[i - 1]]);
  });
});
