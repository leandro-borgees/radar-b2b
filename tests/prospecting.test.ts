import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("@/modules/intel/research", () => ({ runResearch: vi.fn() }));

import type { ResearchDeps } from "@/modules/intel/research";
import { runResearch } from "@/modules/intel/research";
import { LIBRARY, resolveTerm } from "@/modules/signals/prospecting-library";
import { runProspecting } from "@/modules/signals/prospecting";

const mockedRunResearch = runResearch as unknown as ReturnType<typeof vi.fn>;

function dbWithHistory(requests: string[] = [], priorities: number[] = []) {
  return {
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          gte: async () => ({
            data: table === "signals" ? priorities.map((priority) => ({ priority })) : requests.map((request) => ({ request })),
            error: null,
          }),
        }),
      }),
    }),
  } as unknown as ResearchDeps["db"];
}

const deps = (db = dbWithHistory()): ResearchDeps =>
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
    await runProspecting(deps(dbWithHistory([resolved])), { budget: 1, front: "explicit" });
    const calledWith = mockedRunResearch.mock.calls.map((c) => c[1]);
    expect(calledWith).not.toContain(resolved);
  });

  it("agrega priorityBuckets a partir dos sinais salvos na execução (A >= 70, B >= 40, C abaixo)", async () => {
    mockedRunResearch.mockResolvedValue({ items: [], added: 1, duplicates: 0, runId: "r1" });
    const report = await runProspecting(deps(dbWithHistory([], [80, 50, 10])), { budget: 1, front: "explicit" });
    expect(report.priorityBuckets).toEqual({ A: 1, B: 1, C: 1 });
  });
});
