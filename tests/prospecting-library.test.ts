import { describe, expect, it } from "vitest";
import { LIBRARY, pickTerms, resolveTerm, type TermScore } from "@/modules/signals/prospecting-library";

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

  it("com desempenho histórico, prioriza o termo que mais rendeu, mesmo com prioridade igual", () => {
    const [a, b] = LIBRARY.filter((t) => t.front === "explicit" && t.priority === LIBRARY[0].priority);
    const performance = new Map<string, TermScore>([[a.id, { queries: 3, yield: 2 }], [b.id, { queries: 3, yield: 0.1 }]]);
    const picked = pickTerms({ front: "explicit", budget: 2, exclude: new Set([...LIBRARY.filter((t) => t.front === "explicit").map((t) => t.id)].filter((id) => id !== a.id && id !== b.id)), performance });
    expect(picked.map((t) => t.id)).toEqual([a.id, b.id]);
  });

  it("termo sem nenhum achado salvo em 2+ consultas (improdutivo) só entra depois dos outros", () => {
    const [good, bad] = LIBRARY.filter((t) => t.front === "explicit").slice(0, 2);
    const performance = new Map<string, TermScore>([[bad.id, { queries: 3, yield: 0 }], [good.id, { queries: 1, yield: 0 }]]);
    const picked = pickTerms({ front: "explicit", budget: LIBRARY.filter((t) => t.front === "explicit").length, performance });
    expect(picked.at(-1)!.id).toBe(bad.id);
  });

  it("reserva parte do orçamento para termos nunca pesquisados (exploração), mesmo havendo histórico bom de outros", () => {
    const explicit = LIBRARY.filter((t) => t.front === "explicit");
    const seen = explicit.slice(0, explicit.length - 1);
    const unseen = explicit.at(-1)!;
    const performance = new Map<string, TermScore>(seen.map((t) => [t.id, { queries: 5, yield: 3 }]));
    const picked = pickTerms({ front: "explicit", budget: 3, performance });
    expect(picked.map((t) => t.id)).toContain(unseen.id);
  });
});
