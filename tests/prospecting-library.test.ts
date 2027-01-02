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

describe("biblioteca canônica de 1.460 termos (ANEXO A, pedido do dono, 03/01/2027 — já escritos, não gerados por IA)", () => {
  const CANONICAL_CATEGORIES = ["demand_brindes", "corporate_kits", "packaging", "fairs", "conventions", "expansion",
    "franchises", "hr_endomarketing", "onboarding", "seasonal", "marketing_activation", "launches", "sponsorship",
    "recurring_buyers", "agencies_events", "recognition"];
  const canonical = LIBRARY.filter((t) => t.id.startsWith("canonical:"));

  it("tem exatamente 1.460 entradas canônicas", () => {
    expect(canonical).toHaveLength(1460);
  });

  it("cobre exatamente as 16 categorias do ANEXO A", () => {
    expect(new Set(canonical.map((t) => t.category))).toEqual(new Set(CANONICAL_CATEGORIES));
  });

  it("respeita a quantidade por categoria do ANEXO A (100/80/80/120/80/120/80/120/60/100/100/80/60/120/80/80)", () => {
    const expected: Record<string, number> = { demand_brindes: 100, corporate_kits: 80, packaging: 80, fairs: 120,
      conventions: 80, expansion: 120, franchises: 80, hr_endomarketing: 120, onboarding: 60, seasonal: 100,
      marketing_activation: 100, launches: 80, sponsorship: 60, recurring_buyers: 120, agencies_events: 80, recognition: 80 };
    for (const cat of CANONICAL_CATEGORIES) {
      expect(canonical.filter((t) => t.category === cat)).toHaveLength(expected[cat]);
    }
  });

  it("todos os IDs canônicos são únicos", () => {
    const ids = canonical.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("nenhum texto de consulta canônica se repete", () => {
    const texts = canonical.map((t) => t.template.toLowerCase());
    expect(new Set(texts).size).toBe(texts.length);
  });

  it("a frente 'recurring_buyers' (REC) vira front recorrente com prefixo site:linkedin.com/posts", () => {
    const rec = canonical.filter((t) => t.category === "recurring_buyers");
    expect(rec.every((t) => t.front === "recurring")).toBe(true);
    expect(rec.every((t) => t.template.includes("site:linkedin.com/posts"))).toBe(true);
  });

  it("demanda explícita (DEM/KIT/EMB) vira front explicit, sem site:linkedin.com", () => {
    const explicitCanon = canonical.filter((t) => ["demand_brindes", "corporate_kits", "packaging"].includes(t.category));
    expect(explicitCanon.every((t) => t.front === "explicit")).toBe(true);
    expect(explicitCanon.every((t) => !t.template.includes("site:linkedin.com"))).toBe(true);
  });

  it("IDs do ANEXO A (DEM-001 etc.) ficam preservados, namespaced, dentro do id interno", () => {
    expect(canonical.some((t) => t.id === "canonical:DEM-001")).toBe(true);
    expect(canonical.some((t) => t.id === "canonical:REC-120")).toBe(true);
  });

  it("pickTerms aceita front 'all' incluindo a biblioteca canônica sem quebrar o orçamento", () => {
    const picked = pickTerms({ front: "all", budget: 32, exclude: new Set() });
    expect(picked).toHaveLength(32);
    expect(new Set(picked.map((t) => t.front)).size).toBeGreaterThan(1);
  });

  it("pickTerms com desempenho (caminho real de linkedin:suggest/prospect) também cobre a biblioteca canônica, depois que os termos de prioridade alta sem histórico já foram explorados", () => {
    const picked = pickTerms({ front: "all", budget: LIBRARY.length, performance: new Map() });
    expect(picked.some((t) => t.id.startsWith("canonical:"))).toBe(true);
  });
});
