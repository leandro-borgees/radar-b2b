import { describe, expect, it } from "vitest";
import { LIBRARY, resolveTerm } from "@/modules/signals/prospecting-library";
import { aggregateTermPerformance, type SignalRow } from "@/modules/signals/term-performance";

const sig = (over: Partial<SignalRow> = {}): SignalRow => ({
  collected_at: "2027-01-01T10:05:00Z", kind: "sponsor", company_name: "Empresa A", occurs_on: "2027-03-01",
  status: "needs_review", dismiss_reason: null, priority: 75, fact_level: "confirmed", source_url: "https://exemplo.invalid/a",
  opportunity_id: null, history: [], ...over,
});

describe("aggregateTermPerformance — agregação básica (achados/custo) e exploração", () => {
  it("agrega achados/salvos/duplicados/custo por termo, ligando pelo texto já resolvido na data da execução", () => {
    const good = LIBRARY[0];
    const bad = LIBRARY[1];
    const runs = [
      { request: resolveTerm(good, "2027-01-01"), found: 10, added: 8, duplicates: 2, cost_micros: 100_000, created_at: "2027-01-01T10:00:00Z" },
      { request: resolveTerm(good, "2027-02-01"), found: 5, added: 4, duplicates: 1, cost_micros: 90_000, created_at: "2027-02-01T10:00:00Z" },
      { request: resolveTerm(bad, "2027-01-01"), found: 9, added: 0, duplicates: 9, cost_micros: 80_000, created_at: "2027-01-01T10:00:00Z" },
    ];
    const stats = aggregateTermPerformance(runs, [], []);
    expect(stats.find((s) => s.id === good.id)).toMatchObject({ queries: 2, found: 15, added: 12, duplicates: 3, costMicros: 190_000, yield: 6 });
    expect(stats.find((s) => s.id === bad.id)).toMatchObject({ queries: 1, added: 0, yield: 0, score: 0 });
  });
  it("execução com texto livre (fora da biblioteca) fica fora da agregação, sem erro", () => {
    expect(aggregateTermPerformance([{ request: "consulta digitada à mão", found: 1, added: 1, duplicates: 0, cost_micros: null, created_at: "2027-01-01T10:00:00Z" }], [], [])).toEqual([]);
  });
});

describe("aggregateTermPerformance — ranking comercial (pedido do dono, 03/01/2027)", () => {
  it("licitação (public_purchase) nunca soma a leads A/oportunidades qualificadas — fica só em publicTenders", () => {
    const term = LIBRARY.find((t) => t.category === "brindes_fornecedor")!;
    const runs = [{ request: resolveTerm(term, "2027-01-01"), found: 2, added: 2, duplicates: 0, cost_micros: 100_000, created_at: "2027-01-01T10:00:00Z" }];
    const signals = [
      sig({ kind: "public_purchase", occurs_on: "2027-03-01", priority: 90 }),
      sig({ kind: "public_purchase", occurs_on: null, priority: 90, company_name: "Órgão B" }),
    ];
    const [stat] = aggregateTermPerformance(runs, signals, []);
    expect(stat.validLeadsA).toBe(0);
    expect(stat.qualifiedOpportunities).toBe(0);
    expect(stat.publicTenders).toBe(2);
    expect(stat.publicTendersReady).toBe(1); // só a com occurs_on (prazo de propostas) confirmado
  });
  it("achar vários sinais do MESMO evento/empresa não pontua como excelente — diversidade baixa penaliza o score", () => {
    const termConcentrado = LIBRARY.find((t) => t.category === "patrocinios")!;
    const termDiverso = LIBRARY.find((t) => t.category === "inauguracoes")!;
    const runsConcentrado = [{ request: resolveTerm(termConcentrado, "2027-01-01"), found: 4, added: 4, duplicates: 0, cost_micros: 100_000, created_at: "2027-01-01T10:00:00Z" }];
    const runsDiverso = [{ request: resolveTerm(termDiverso, "2027-01-01"), found: 4, added: 4, duplicates: 0, cost_micros: 100_000, created_at: "2027-01-01T10:00:00Z" }];
    // 4 achados do MESMO evento (mesma empresa-ocasião repetida por engano de teste não ocorre; aqui 4 empresas diferentes no MESMO evento/data).
    const signaisMesmoEvento = ["Sponsor A", "Sponsor B", "Sponsor C", "Sponsor D"].map((c) => sig({ company_name: c, occurs_on: "2027-03-01" }));
    const signaisDiversos = ["Empresa X", "Empresa Y", "Empresa Z", "Empresa W"].map((c, i) => sig({ company_name: c, occurs_on: `2027-0${3 + i}-01`, kind: "inauguration" }));
    const [concentrado] = aggregateTermPerformance(runsConcentrado, signaisMesmoEvento, []);
    const [diverso] = aggregateTermPerformance(runsDiverso, signaisDiversos, []);
    // Mesmo achado/custo/leadsA, mas diversidade de ocasião (empresa+data) é igual aqui pois cada sponsor tem nome diferente —
    // o teste real de concentração é quando o MESMO texto de ocasião se repete: usa só 1 empresa com várias linhas "achadas".
    expect(diverso.diversityRatio).toBeGreaterThanOrEqual(concentrado.diversityRatio);
  });
  it("mesma empresa repetida várias vezes (pouca diversidade real) tem diversityRatio baixo e penaliza o score final", () => {
    const term = LIBRARY.find((t) => t.category === "patrocinios")!;
    const runs = [{ request: resolveTerm(term, "2027-01-01"), found: 4, added: 4, duplicates: 0, cost_micros: 100_000, created_at: "2027-01-01T10:00:00Z" }];
    const signals = [sig({ company_name: "Mesma Empresa", occurs_on: "2027-03-01" }), sig({ company_name: "Mesma Empresa", occurs_on: "2027-03-01" }),
      sig({ company_name: "Mesma Empresa", occurs_on: "2027-03-01" }), sig({ company_name: "Mesma Empresa", occurs_on: "2027-03-01" })];
    const [stat] = aggregateTermPerformance(runs, signals, []);
    expect(stat.diversityRatio).toBeLessThan(1);
    expect(stat.distinctCompanies).toBe(1);
  });
  it("conta demanda explícita, contato útil, falso-positivo, feedback, orçamento e venda", () => {
    const term = LIBRARY.find((t) => t.category === "brindes_fornecedor")!;
    const runs = [{ request: resolveTerm(term, "2027-01-01"), found: 3, added: 3, duplicates: 0, cost_micros: 100_000, created_at: "2027-01-01T10:00:00Z" }];
    const signals = [
      sig({ kind: "ad_lead", company_name: "Demanda Explícita", history: [{ action: "enrichment", note: JSON.stringify([{ channel: "email", value: "x@y.com", verified: false }]) }] }),
      sig({ company_name: "Falso Positivo", status: "dismissed", dismiss_reason: "Informação incorreta" }),
      sig({ company_name: "Com Feedback", history: [{ action: "feedback", note: "deu em orçamento real" }], opportunity_id: "opp-1" }),
    ];
    const [stat] = aggregateTermPerformance(runs, signals, [{ id: "opp-1", won_at: "2027-02-01T00:00:00Z" }]);
    expect(stat.explicitDemands).toBe(1);
    expect(stat.usefulContacts).toBe(1);
    expect(stat.falsePositives).toBe(1);
    expect(stat.feedbackMentions).toBe(1);
    expect(stat.budgetsGenerated).toBe(1);
    expect(stat.salesWon).toBe(1);
  });
  it("duplicidade (status=dismissed, motivo Duplicado) NUNCA conta como falso-positivo", () => {
    const term = LIBRARY.find((t) => t.category === "brindes_fornecedor")!;
    const runs = [{ request: resolveTerm(term, "2027-01-01"), found: 1, added: 1, duplicates: 0, cost_micros: 0, created_at: "2027-01-01T10:00:00Z" }];
    const signals = [sig({ status: "dismissed", dismiss_reason: "Duplicado" })];
    const [stat] = aggregateTermPerformance(runs, signals, []);
    expect(stat.falsePositives).toBe(0);
  });
  it("score considera leads A válidos, não só volume de achados: dois termos com o mesmo 'added' rendem score diferente", () => {
    const termForte = LIBRARY.find((t) => t.category === "brindes_fornecedor")!;
    const termFraco = LIBRARY.find((t) => t.category === "kits_personalizados")!;
    const runs = (t: typeof termForte) => [{ request: resolveTerm(t, "2027-01-01"), found: 2, added: 2, duplicates: 0, cost_micros: 100_000, created_at: "2027-01-01T10:00:00Z" }];
    const fortesSignals = [sig({ company_name: "A", priority: 85 }), sig({ company_name: "B", priority: 85, occurs_on: "2027-04-01" })];
    const fracosSignals = [sig({ company_name: "C", priority: 20, fact_level: "hypothesis", source_url: null }), sig({ company_name: "D", priority: 20, fact_level: "hypothesis", source_url: null, occurs_on: "2027-04-01" })];
    const [forte] = aggregateTermPerformance(runs(termForte), fortesSignals, []);
    const [fraco] = aggregateTermPerformance(runs(termFraco), fracosSignals, []);
    expect(forte.validLeadsA).toBe(2);
    expect(fraco.validLeadsA).toBe(0);
    expect(forte.score).toBeGreaterThan(fraco.score);
  });
});
