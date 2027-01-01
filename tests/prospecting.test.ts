import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("@/modules/intel/research", () => ({ runResearch: vi.fn() }));
vi.mock("@/modules/signals/enrichment", () => ({ confirmOccasion: vi.fn(), discoverContacts: vi.fn() }));
vi.mock("@/modules/signals/service", async (importOriginal) =>
  ({ ...(await importOriginal<object>()), reclassifyAfterConfirmation: vi.fn(), previewContacts: vi.fn() }));

import type { ResearchDeps } from "@/modules/intel/research";
import { runResearch } from "@/modules/intel/research";
import { confirmOccasion, discoverContacts } from "@/modules/signals/enrichment";
import { LIBRARY, resolveTerm } from "@/modules/signals/prospecting-library";
import { detectCompetitorNoise, detectDirectoryNoise, parseBudget, runProspecting, selectForEnrichment, selectForInvestigation } from "@/modules/signals/prospecting";
import { previewContacts, reclassifyAfterConfirmation } from "@/modules/signals/service";
import { dedupeKey } from "@/modules/signals/signal";

const mockedRunResearch = runResearch as unknown as ReturnType<typeof vi.fn>;
const mockedConfirmOccasion = confirmOccasion as unknown as ReturnType<typeof vi.fn>;
const mockedDiscoverContacts = discoverContacts as unknown as ReturnType<typeof vi.fn>;
const mockedReclassify = reclassifyAfterConfirmation as unknown as ReturnType<typeof vi.fn>;
const mockedPreviewContacts = previewContacts as unknown as ReturnType<typeof vi.fn>;

type SignalRow = { id: string; dedupe_key: string; priority: number | null; kind: string; occurs_on: string | null; status: string };
type Filter = (r: Record<string, unknown>) => boolean;

function chain(rows: Record<string, unknown>[], filters: Filter[] = []) {
  const self = {
    // workspace_id não está nas fixtures (fixture já é de um único workspace): não filtra por ele.
    eq: (c: string, v: unknown) => chain(rows, c === "workspace_id" ? filters : [...filters, (r) => r[c] === v]),
    gte: (c: string, v: unknown) => chain(rows, [...filters, (r) => (r[c] as string) >= (v as string)]),
    in: (c: string, vs: unknown[]) => chain(rows, [...filters, (r) => vs.includes(r[c])]),
    then: (resolve: (v: { data: unknown[]; error: null }) => void) =>
      resolve({ data: rows.filter((r) => filters.every((f) => f(r))), error: null }),
    maybeSingle: async () => ({ data: rows.find((r) => filters.every((f) => f(r))) ?? null, error: null }),
  };
  return self;
}

function updateChain(rows: Record<string, unknown>[], patch: Record<string, unknown>, filters: Filter[] = []) {
  const self = {
    eq: (c: string, v: unknown) => updateChain(rows, patch, c === "workspace_id" ? filters : [...filters, (r) => r[c] === v]),
    in: (c: string, vs: unknown[]) => updateChain(rows, patch, [...filters, (r) => vs.includes(r[c])]),
    then: (resolve: (v: { error: null }) => void) => {
      for (const r of rows) if (filters.every((f) => f(r))) Object.assign(r, patch);
      resolve({ error: null });
    },
  };
  return self;
}

/** Fake mínimo de banco: `research_runs` só para histórico de pedidos, `signals` em memória (lido e atualizado). */
function fakeDb(requests: string[] = [], signalRows: SignalRow[] = []) {
  // created_at/collected_at fixos no futuro: passam qualquer filtro `.gte(..., <momento real da execução>)`.
  const research = requests.map((request) => ({ request, created_at: "2099-01-01T00:00:00.000Z" }));
  for (const r of signalRows as unknown as { collected_at?: string }[]) r.collected_at = "2099-01-01T00:00:00.000Z";
  const signals = signalRows as unknown as Record<string, unknown>[];
  return {
    from: (name: string) => {
      if (name === "research_runs") return { select: () => chain(research) };
      return { select: () => chain(signals), update: (patch: Record<string, unknown>) => updateChain(signals, patch) };
    },
  } as unknown as ResearchDeps["db"];
}

const deps = (db = fakeDb()): ResearchDeps =>
  ({ db, workspaceId: "w1", userId: null, today: "2027-01-01", search: {} as ResearchDeps["search"] });

beforeEach(() => {
  mockedRunResearch.mockReset();
  mockedConfirmOccasion.mockReset().mockResolvedValue({ error: "sem provedor (padrão do teste)" });
  mockedDiscoverContacts.mockReset().mockResolvedValue({ candidates: [], source: "economy" });
  mockedReclassify.mockReset();
  mockedPreviewContacts.mockReset();
});

describe("runProspecting", () => {
  it("roda até o orçamento e agrega totais", async () => {
    mockedRunResearch.mockResolvedValue({ items: [], added: 2, duplicates: 1, runId: "r1" });
    const report = await runProspecting(deps(), { budget: 3, front: "explicit" });
    expect(mockedRunResearch).toHaveBeenCalledTimes(3);
    expect(report.totals).toMatchObject({ queries: 3, added: 6, duplicates: 3, errors: 0 });
  });

  it("sempre pede a importação automática (autoSave) ao motor de pesquisa, sem aprovação por item", async () => {
    mockedRunResearch.mockResolvedValue({ items: [], added: 0, duplicates: 0, runId: null });
    await runProspecting(deps(), { budget: 1, front: "explicit" });
    expect(mockedRunResearch.mock.calls[0][0]).toMatchObject({ autoSave: true });
  });

  it("envia a base de conhecimento comercial (extraGuidance) em toda consulta", async () => {
    mockedRunResearch.mockResolvedValue({ items: [], added: 0, duplicates: 0, runId: null });
    await runProspecting(deps(), { budget: 1, front: "explicit" });
    const call = mockedRunResearch.mock.calls[0][0] as { extraGuidance?: string };
    expect(call.extraGuidance).toBeTruthy();
    expect(call.extraGuidance).toContain("concorrente");
  });

  it("inclui as últimas avaliações do dono (feedback) no guidance, como contexto", async () => {
    mockedRunResearch.mockResolvedValue({ items: [], added: 0, duplicates: 0, runId: null });
    const signalRows = [{ id: "1", dedupe_key: "k1", priority: null, kind: "organizer", occurs_on: null, status: "dismissed",
      history: [{ at: "2027-01-01T00:00:00.000Z", by: null, action: "feedback", note: "Classificação incorreta: era concorrente" }] }] as unknown as SignalRow[];
    await runProspecting(deps(fakeDb([], signalRows)), { budget: 1, front: "explicit" });
    const call = mockedRunResearch.mock.calls[0][0] as { extraGuidance?: string };
    expect(call.extraGuidance).toContain("Classificação incorreta: era concorrente");
  });

  it.each([
    "Cota diária de pesquisas atingida. Tente amanhã.",
    "Cota mensal de pesquisas atingida.",
    "Limite de IA (do dia ou do mês) insuficiente para uma busca.",
    "Retido pela pausa de emergência: nada foi enviado.",
    "Não foi possível conferir a pausa de emergência: nada foi enviado.",
  ])("para no primeiro erro de orçamento/pausa (%s) e não tenta mais termos", async (message) => {
    mockedRunResearch.mockResolvedValueOnce({ error: message });
    const report = await runProspecting(deps(), { budget: 5, front: "explicit" });
    expect(mockedRunResearch).toHaveBeenCalledTimes(1);
    expect(report.stoppedReason).toBe("quota");
  });

  it("erro de uma fonte não trava as próximas", async () => {
    mockedRunResearch
      .mockResolvedValueOnce({ error: "Falha ao ler a fonte." })
      .mockResolvedValue({ items: [], added: 0, duplicates: 0, runId: null });
    const report = await runProspecting(deps(), { budget: 3, front: "explicit" });
    expect(mockedRunResearch).toHaveBeenCalledTimes(3);
    expect(report.terms[0]).toMatchObject({ status: "error" });
    expect(report.totals.errors).toBe(1);
  });

  it("não repete um termo já pesquisado nos últimos 7 dias", async () => {
    const term = LIBRARY.find((t) => t.front === "explicit")!;
    const resolved = resolveTerm(term, "2027-01-01");
    mockedRunResearch.mockResolvedValue({ items: [], added: 0, duplicates: 0, runId: null });
    await runProspecting(deps(fakeDb([resolved])), { budget: 1, front: "explicit" });
    const calledWith = mockedRunResearch.mock.calls.map((c) => c[1]);
    expect(calledWith).not.toContain(resolved);
  });

  it("usa o desempenho histórico real (term-performance) para escolher os termos, não só a prioridade da biblioteca", async () => {
    // Termo de prioridade baixa mas rendimento comprovado deve vir antes de um termo nunca visto.
    const [good] = LIBRARY.filter((t) => t.front === "signal" && t.priority === "baixa");
    const research = [{ request: resolveTerm(good, "2026-12-01"), created_at: "2026-12-01T10:00:00Z", status: "done", found: 5, added: 5, duplicates: 0, cost_micros: 1000 }];
    const db = { from: (name: string) => name === "research_runs" ? { select: () => chain(research) } : { select: () => chain([]) } } as unknown as ResearchDeps["db"];
    mockedRunResearch.mockResolvedValue({ items: [], added: 0, duplicates: 0, runId: null });
    await runProspecting(deps(db), { budget: 2, front: "signal" });
    const calledWith = mockedRunResearch.mock.calls.map((c) => c[1]);
    expect(calledWith).toContain(resolveTerm(good, "2027-01-01"));
  });

  it("preserva os resultados já encontrados quando para por cota no meio da fila", async () => {
    mockedRunResearch
      .mockResolvedValueOnce({ items: [], added: 3, duplicates: 0, runId: "r1" })
      .mockResolvedValueOnce({ items: [], added: 2, duplicates: 0, runId: "r2" })
      .mockResolvedValueOnce({ error: "Limite de IA (do dia ou do mês) insuficiente para uma busca." });
    const report = await runProspecting(deps(), { budget: 5, front: "explicit" });
    expect(mockedRunResearch).toHaveBeenCalledTimes(3);
    expect(report.stoppedReason).toBe("quota");
    expect(report.terms.filter((t) => t.status === "done")).toHaveLength(2);
    expect(report.totals.added).toBe(5);
  });

  it("separa licitações públicas (public_purchase) do bucket comercial A/B/C", async () => {
    mockedRunResearch.mockResolvedValue({ items: [], added: 1, duplicates: 0, runId: "r1" });
    const signalRows: SignalRow[] = [
      { id: "1", dedupe_key: "d1", priority: 80, kind: "expansion", occurs_on: null, status: "new" },
      { id: "2", dedupe_key: "d2", priority: 90, kind: "public_purchase", occurs_on: "2027-02-01", status: "new" },
      { id: "3", dedupe_key: "d3", priority: 90, kind: "public_purchase", occurs_on: "2026-12-01", status: "new" },
    ];
    const report = await runProspecting(deps(fakeDb([], signalRows)), { budget: 1, front: "explicit" });
    expect(report.commercial).toEqual({ A: 1, B: 0, C: 0 });
    expect(report.publicPurchase).toEqual({ total: 2, open: 1 });
  });

  it("conta quantos resultados vieram de linkedin.com", async () => {
    mockedRunResearch.mockResolvedValue({
      items: [
        { sourceUrl: "https://www.linkedin.com/posts/fulano_vagas-activity", kind: "other", companyName: "X" },
        { sourceUrl: "https://exemplo.com.br/noticia", kind: "other", companyName: "Y" },
      ],
      added: 2, duplicates: 0, runId: "r1",
    });
    const report = await runProspecting(deps(), { budget: 1, front: "explicit" });
    expect(report.totals.fromLinkedin).toBe(1);
  });

  it("marca programaticamente (não só por prompt) o item de domínio diferente numa consulta site:linkedin.com, sem mexer no que já é linkedin.com", async () => {
    let receivedTagItem: ((item: { sourceUrl: string | null; evidence: string | null }) => unknown) | undefined;
    mockedRunResearch.mockImplementation(async (d?: { tagItem?: typeof receivedTagItem }) => {
      if (d?.tagItem) receivedTagItem = d.tagItem;
      return { items: [], added: 0, duplicates: 0, runId: "r1" };
    });
    const term = LIBRARY.find((t) => t.template.includes("site:linkedin.com"))!;
    const budget = LIBRARY.filter((t) => t.front === term.front).length;
    await runProspecting(deps(), { budget, front: term.front });
    expect(receivedTagItem).toBeTypeOf("function");
    const other = { sourceUrl: "https://exemplo.com.br/noticia", evidence: "texto original" };
    expect((receivedTagItem!(other) as { evidence: string }).evidence).toContain("busca complementar");
    const linkedin = { sourceUrl: "https://www.linkedin.com/posts/x", evidence: "texto original" };
    expect(receivedTagItem!(linkedin)).toEqual(linkedin);
  });

  it("consulta com site:linkedin.com que não trouxe nenhum resultado desse domínio registra zero, não substitui por outra fonte", async () => {
    // Pedido do dono (03/01/2027): nunca conflar "achou algo" com "achou do LinkedIn" quando o termo mirava o domínio.
    mockedRunResearch.mockResolvedValue({
      items: [{ sourceUrl: "https://exemplo.com.br/noticia-terceiro", kind: "other", companyName: "Y" }],
      added: 1, duplicates: 0, runId: "r1",
    });
    const term = LIBRARY.find((t) => t.template.includes("site:linkedin.com"));
    if (!term) throw new Error("fixture: esperava ao menos um termo site:linkedin.com na biblioteca");
    const budget = LIBRARY.filter((t) => t.front === term.front).length;
    const report = await runProspecting(deps(), { budget, front: term.front });
    const outcome = report.terms.find((t) => t.term === resolveTerm(term, "2027-01-01"));
    expect(outcome).toMatchObject({ linkedinTargeted: true, linkedinFound: 0, found: 1 });
    expect(report.totals.linkedinZeroResults).toBeGreaterThanOrEqual(1);
  });

  it("descarta sinais kind=fair/organizer: a feira existir não é uma empresa com necessidade real", async () => {
    const items = [
      { sourceUrl: "https://a.com.br/feira1", kind: "fair" as const, companyName: "Feira A", description: "d", occursOn: null, sourceName: "blog", evidence: null, score: null },
      { sourceUrl: "https://b.com.br/feira2", kind: "fair" as const, companyName: "Feira B", description: "d", occursOn: null, sourceName: "blog", evidence: null, score: null },
      { sourceUrl: "https://c.com.br/expansao", kind: "expansion" as const, companyName: "Empresa Real", description: "d", occursOn: null, sourceName: "notícia", evidence: null, score: null },
    ];
    const signalRows: SignalRow[] = items.map((item, i) => ({
      id: String(i + 1), dedupe_key: dedupeKey(item), priority: 59, kind: item.kind, occurs_on: null, status: "new",
    }));
    mockedRunResearch.mockResolvedValue({ items, added: 3, duplicates: 0, runId: "r1" });
    const report = await runProspecting(deps(fakeDb([], signalRows)), { budget: 1, front: "explicit" });
    expect(report.dismissedNoise).toBe(2);
  });
});

describe("selectForInvestigation", () => {
  const base = { id: "x", kind: "other", priority: 20, factLevel: "confirmed", occursOn: "2027-06-01", sourceUrl: "https://x.com", evidence: "e", score: null as number | null };
  it("prioriza demanda explícita, B perto de A, ocasião de alta compatibilidade e evidência incompleta", () => {
    const candidates = [
      { ...base, id: "c-distante", priority: 20 }, // não deveria ser escolhido
      { ...base, id: "b-perto-de-a", priority: 65 },
      { ...base, id: "demanda-explicita", kind: "ad_lead", priority: 10 },
      { ...base, id: "alta-compatibilidade", factLevel: "hypothesis", score: 80, priority: 10 },
      { ...base, id: "evidencia-incompleta", factLevel: "hypothesis", priority: 10 },
    ];
    const picked = selectForInvestigation(candidates, 10).map((c) => c.id);
    expect(picked).toEqual(expect.arrayContaining(["b-perto-de-a", "demanda-explicita", "alta-compatibilidade", "evidencia-incompleta"]));
    expect(picked).not.toContain("c-distante");
  });
  it("nunca passa do limite, mesmo com muitos candidatos bons", () => {
    const many = Array.from({ length: 10 }, (_, i) => ({ ...base, id: `ad-${i}`, kind: "ad_lead" }));
    expect(selectForInvestigation(many, 3)).toHaveLength(3);
  });
});

describe("investigação complementar automática (runProspecting)", () => {
  it("investiga os sinais mais promissores desta rodada e reclassifica quando confirmado, respeitando o orçamento", async () => {
    const rows: SignalRow[] = [{ id: "s1", dedupe_key: "k1", priority: 65, kind: "other", occurs_on: "2027-06-01", status: "needs_review" } as SignalRow];
    (rows[0] as unknown as Record<string, unknown>).fact_level = "hypothesis";
    (rows[0] as unknown as Record<string, unknown>).source_url = "https://x.com";
    (rows[0] as unknown as Record<string, unknown>).score = null;
    (rows[0] as unknown as Record<string, unknown>).evidence = "e";
    (rows[0] as unknown as Record<string, unknown>).company_name = "Empresa X";
    (rows[0] as unknown as Record<string, unknown>).description = "fato";
    (rows[0] as unknown as Record<string, unknown>).city = "SP";
    mockedRunResearch.mockResolvedValue({ items: [], added: 0, duplicates: 0, runId: null });
    mockedConfirmOccasion.mockResolvedValue({ summary: "confirmado", occasionConfirmed: true, occursOn: "2027-06-02", sourceUrl: "https://oficial.com" });
    mockedReclassify.mockResolvedValue({ reclassified: true, before: { factLevel: "hypothesis", priority: 65 } });
    const report = await runProspecting(deps(fakeDb([], rows)), { budget: 10, front: "explicit" });
    expect(report.investigation).toEqual({ attempted: 1, confirmed: 1, reclassified: 1 });
    expect(mockedReclassify).toHaveBeenCalledWith(expect.anything(), "w1", "s1", null,
      expect.objectContaining({ occasionConfirmed: true }));
  });
  it("orçamento pequeno demais não gera nenhuma investigação extra", async () => {
    const rows: SignalRow[] = [{ id: "s1", dedupe_key: "k1", priority: 65, kind: "other", occurs_on: "2027-06-01", status: "needs_review" } as SignalRow];
    mockedRunResearch.mockResolvedValue({ items: [], added: 0, duplicates: 0, runId: null });
    const report = await runProspecting(deps(fakeDb([], rows)), { budget: 2, front: "explicit" });
    expect(report.investigation).toEqual({ attempted: 0, confirmed: 0, reclassified: 0 });
    expect(mockedConfirmOccasion).not.toHaveBeenCalled();
  });
});

describe("detectDirectoryNoise", () => {
  it("marca kind=fair sempre, mesmo em URLs diferentes — a feira não é a empresa prospect", () => {
    const items = [
      { sourceUrl: "https://a.com.br/feira1", kind: "fair", companyName: "Feira A", description: "", evidence: null },
      { sourceUrl: "https://b.com.br/feira2", kind: "fair", companyName: "Feira B", description: "", evidence: null },
    ] as Parameters<typeof detectDirectoryNoise>[0];
    expect(detectDirectoryNoise(items)).toHaveLength(2);
  });

  it("marca organizer genérico (sem evidência de necessidade comercial), mas não descarta incondicionalmente", () => {
    const generic = { sourceUrl: "https://c.com.br/organizador", kind: "organizer" as const, companyName: "Organizador X", description: "Calendário de feiras 2027", evidence: null };
    const withNeed = { sourceUrl: "https://d.com.br/organizador2", kind: "organizer" as const, companyName: "Organizador Y", description: "Busca patrocinadores para fornecer brindes aos participantes", evidence: null };
    const items = [generic, withNeed] as Parameters<typeof detectDirectoryNoise>[0];
    expect(detectDirectoryNoise(items)).toEqual([generic]);
  });

  it("não marca sponsor (nomeia a marca patrocinadora, uma empresa real)", () => {
    const items = [
      { sourceUrl: "https://a.com.br/patrocinio", kind: "sponsor", companyName: "Marca X", description: "", evidence: null },
    ] as Parameters<typeof detectDirectoryNoise>[0];
    expect(detectDirectoryNoise(items)).toHaveLength(0);
  });

  it("não marca outros kinds (expansion, inauguration etc.)", () => {
    const items = [
      { sourceUrl: "https://a.com.br/1", kind: "expansion", companyName: "A", description: "", evidence: null },
      { sourceUrl: "https://a.com.br/2", kind: "inauguration", companyName: "B", description: "", evidence: null },
    ] as Parameters<typeof detectDirectoryNoise>[0];
    expect(detectDirectoryNoise(items)).toHaveLength(0);
  });
});

describe("detectCompetitorNoise", () => {
  it("marca site de concorrente conhecido só nas consultas de demanda explícita", () => {
    const items = [{ sourceUrl: "https://www.cotebrindes.com.br/catalogo", kind: "other", companyName: "Cote Brindes" }] as Parameters<typeof detectCompetitorNoise>[0];
    expect(detectCompetitorNoise(items, "explicit")).toHaveLength(1);
    expect(detectCompetitorNoise(items, "signal")).toHaveLength(0);
    expect(detectCompetitorNoise(items, "all")).toHaveLength(0);
  });

  it("não marca domínio fora da lista", () => {
    const items = [{ sourceUrl: "https://www.empresa-real.com.br/noticia", kind: "other", companyName: "Empresa Real" }] as Parameters<typeof detectCompetitorNoise>[0];
    expect(detectCompetitorNoise(items, "explicit")).toHaveLength(0);
  });
});

describe("selectForEnrichment", () => {
  const base = { id: "x", priority: 50, status: "needs_review", factLevel: "confirmed", sourceUrl: "https://x.com" };
  it("só pega fato confirmado e com fonte, nunca hipótese nem sem fonte", () => {
    const candidates = [
      { ...base, id: "confirmado-com-fonte" },
      { ...base, id: "hipotese", factLevel: "hypothesis" },
      { ...base, id: "sem-fonte", sourceUrl: null },
      { ...base, id: "ja-aceito", status: "accepted" },
    ];
    expect(selectForEnrichment(candidates, 10).map((c) => c.id)).toEqual(["confirmado-com-fonte"]);
  });
  it("prioriza por prioridade e nunca passa do limite", () => {
    const candidates = [{ ...base, id: "baixa", priority: 30 }, { ...base, id: "alta", priority: 90 }];
    expect(selectForEnrichment(candidates, 1).map((c) => c.id)).toEqual(["alta"]);
  });
});

describe("reserva de orçamento por etapa (runProspecting) — pedido do dono, 01/01/2027", () => {
  it("com orçamento pequeno, a descoberta usa tudo — reserva zero não tira nada dela", async () => {
    mockedRunResearch.mockResolvedValue({ items: [], added: 0, duplicates: 0, runId: null });
    const report = await runProspecting(deps(), { budget: 5, front: "explicit" });
    expect(mockedRunResearch).toHaveBeenCalledTimes(5);
    expect(report.totals.queries).toBe(5);
  });

  it("com orçamento maior, a descoberta roda com menos consultas do que o orçamento total — a diferença fica reservada para investigação e enriquecimento", async () => {
    mockedRunResearch.mockResolvedValue({ items: [], added: 0, duplicates: 0, runId: null });
    const report = await runProspecting(deps(), { budget: 10, front: "explicit" });
    // reserva: floor(10*0.15)=1 para investigação + 1 para enriquecimento => descoberta com 8.
    expect(mockedRunResearch).toHaveBeenCalledTimes(8);
    expect(report.totals.queries).toBe(8);
  });

  it("enriquecimento automático tenta os sinais mais fortes desta rodada e registra o contato encontrado", async () => {
    const rows: SignalRow[] = [{ id: "s1", dedupe_key: "k1", priority: 80, kind: "other", occurs_on: null, status: "needs_review" } as SignalRow];
    (rows[0] as unknown as Record<string, unknown>).fact_level = "confirmed";
    (rows[0] as unknown as Record<string, unknown>).source_url = "https://x.com";
    (rows[0] as unknown as Record<string, unknown>).company_name = "Empresa X";
    (rows[0] as unknown as Record<string, unknown>).company_domain = null;
    (rows[0] as unknown as Record<string, unknown>).city = "SP";
    (rows[0] as unknown as Record<string, unknown>).description = "fato";
    (rows[0] as unknown as Record<string, unknown>).evidence = null;
    (rows[0] as unknown as Record<string, unknown>).history = [];
    mockedRunResearch.mockResolvedValue({ items: [], added: 0, duplicates: 0, runId: null });
    mockedDiscoverContacts.mockResolvedValue({ candidates: [{ channel: "email", value: "c@x.com", verified: false, kind: "department" }], source: "economy" });
    const report = await runProspecting(deps(fakeDb([], rows)), { budget: 10, front: "explicit" });
    expect(report.enrichment).toEqual({ attempted: 1, found: 1 });
    expect(mockedDiscoverContacts).toHaveBeenCalledTimes(1);
    expect(mockedPreviewContacts).toHaveBeenCalledWith(expect.anything(), "w1", "s1", null,
      [{ channel: "email", value: "c@x.com", verified: false, kind: "department" }]);
  });

  it("orçamento pequeno demais não gera nenhum enriquecimento extra", async () => {
    const rows: SignalRow[] = [{ id: "s1", dedupe_key: "k1", priority: 80, kind: "other", occurs_on: null, status: "needs_review" } as SignalRow];
    (rows[0] as unknown as Record<string, unknown>).fact_level = "confirmed";
    (rows[0] as unknown as Record<string, unknown>).source_url = "https://x.com";
    mockedRunResearch.mockResolvedValue({ items: [], added: 0, duplicates: 0, runId: null });
    const report = await runProspecting(deps(fakeDb([], rows)), { budget: 2, front: "explicit" });
    expect(report.enrichment).toEqual({ attempted: 0, found: 0 });
    expect(mockedDiscoverContacts).not.toHaveBeenCalled();
  });
});

describe("parseBudget", () => {
  it("usa o máximo quando nenhum --budget foi passado", () => {
    expect(parseBudget(undefined, 20)).toBe(20);
  });
  it("aceita 0 como 'nenhuma consulta', nunca cai no padrão", () => {
    expect(parseBudget("0", 20)).toBe(0);
  });
  it("limita ao máximo permitido", () => {
    expect(parseBudget("999", 20)).toBe(20);
  });
  it("rejeita valor não inteiro ou negativo com erro claro", () => {
    expect(() => parseBudget("abc", 20)).toThrow(/inválido/);
    expect(() => parseBudget("-1", 20)).toThrow(/inválido/);
  });
});
