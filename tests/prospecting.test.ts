import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("@/modules/intel/research", () => ({ runResearch: vi.fn() }));

import type { ResearchDeps } from "@/modules/intel/research";
import { runResearch } from "@/modules/intel/research";
import { LIBRARY, resolveTerm } from "@/modules/signals/prospecting-library";
import { detectDirectoryNoise, parseBudget, runProspecting } from "@/modules/signals/prospecting";
import { dedupeKey } from "@/modules/signals/signal";

const mockedRunResearch = runResearch as unknown as ReturnType<typeof vi.fn>;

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

beforeEach(() => mockedRunResearch.mockReset());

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

  it("descarta ruído de calendário/diretório de feiras (mesma URL, 3+ empresas)", async () => {
    const url = "https://blog.exemplo.com.br/calendario-de-feiras-2027";
    const items = [
      { sourceUrl: url, kind: "fair" as const, companyName: "Feira A", description: "d", occursOn: null, sourceName: "blog", evidence: null, score: null },
      { sourceUrl: url, kind: "fair" as const, companyName: "Feira B", description: "d", occursOn: null, sourceName: "blog", evidence: null, score: null },
      { sourceUrl: url, kind: "fair" as const, companyName: "Feira C", description: "d", occursOn: null, sourceName: "blog", evidence: null, score: null },
    ];
    const signalRows: SignalRow[] = items.map((item, i) => ({
      id: String(i + 1), dedupe_key: dedupeKey(item), priority: 59, kind: "fair", occurs_on: null, status: "new",
    }));
    mockedRunResearch.mockResolvedValue({ items, added: 3, duplicates: 0, runId: "r1" });
    const report = await runProspecting(deps(fakeDb([], signalRows)), { budget: 1, front: "explicit" });
    expect(report.dismissedNoise).toBe(3);
  });
});

describe("detectDirectoryNoise", () => {
  it("marca como ruído quando a mesma URL produz 3+ empresas de feira/organizador/patrocinador", () => {
    const url = "https://blog.exemplo.com.br/calendario-de-feiras-2027";
    const items = [
      { sourceUrl: url, kind: "fair", companyName: "Feira A" },
      { sourceUrl: url, kind: "fair", companyName: "Feira B" },
      { sourceUrl: url, kind: "organizer", companyName: "Feira C" },
    ] as Parameters<typeof detectDirectoryNoise>[0];
    expect(detectDirectoryNoise(items)).toHaveLength(3);
  });

  it("não marca quando a mesma URL produz só 1 ou 2 empresas", () => {
    const url = "https://exemplo.com.br/noticia-expansao";
    const items = [
      { sourceUrl: url, kind: "fair", companyName: "Feira A" },
      { sourceUrl: url, kind: "fair", companyName: "Feira B" },
    ] as Parameters<typeof detectDirectoryNoise>[0];
    expect(detectDirectoryNoise(items)).toHaveLength(0);
  });

  it("não marca kinds fora de fair/organizer/sponsor mesmo em quantidade", () => {
    const url = "https://exemplo.com.br/expansoes-2027";
    const items = [
      { sourceUrl: url, kind: "expansion", companyName: "A" },
      { sourceUrl: url, kind: "expansion", companyName: "B" },
      { sourceUrl: url, kind: "expansion", companyName: "C" },
    ] as Parameters<typeof detectDirectoryNoise>[0];
    expect(detectDirectoryNoise(items)).toHaveLength(0);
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
