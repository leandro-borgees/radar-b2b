import { describe, expect, it } from "vitest";
import { relevance, scanPncp, START, toCandidate } from "@/modules/signals/pncp";
import { dedupeKey } from "@/modules/signals/signal";

const record = (over: Record<string, unknown> = {}) => ({
  numeroControlePNCP: "11111111000111-1-000010/2026",
  anoCompra: 2026,
  sequencialCompra: 10,
  orgaoEntidade: { cnpj: "11111111000111", razaoSocial: "MUNICIPIO DE EXEMPLO" },
  unidadeOrgao: { municipioNome: "Campinas", ufSigla: "SP", nomeUnidade: "Secretaria de Cultura" },
  objetoCompra: "Aquisição de brindes personalizados",
  informacaoComplementar: null,
  modalidadeNome: "Pregão - Eletrônico",
  dataEncerramentoProposta: "2027-01-15T09:00:00",
  valorTotalEstimado: 1000,
  situacaoCompraId: 1,
  ...over,
});
const today = "2026-12-25";
const page = (data: unknown[], totalPaginas: number) => new Response(JSON.stringify({ data, totalPaginas }));

describe("PNCP", () => {
  it("reconhece brindes e impressos, ignora o resto", () => {
    expect(relevance("Fornecimento de SQUEEZE")?.score).toBe(85);
    expect(relevance("camisetas, bonés e canetas personalizadas")?.score).toBe(75);
    expect(relevance("Prestação de serviços gráficos")?.score).toBe(60);
    expect(relevance("Fornecimento de troféus")?.score).toBe(50);
    expect(relevance("Prestação de serviços de chaveiro e carimbos")).toBeNull();
    expect(relevance("Pavimentação asfáltica")).toBeNull();
  });
  it("monta o sinal com prazo, cidade, link e evidência", () => {
    expect(toCandidate(record(), today)).toMatchObject({
      kind: "public_purchase", companyName: "MUNICIPIO DE EXEMPLO", occursOn: "2027-01-15", city: "Campinas",
      sourceName: "PNCP", sourceUrl: "https://pncp.gov.br/app/editais/11111111000111/2026/10", score: 85,
    });
    expect(toCandidate(record(), today)?.description).toContain("15/01/2027 às 09:00");
    expect(toCandidate(record({ objetoCompra: `brindes ${"x".repeat(3000)}` }), today)?.evidence).toHaveLength(2000);
  });
  it("descarta vencida, de outro estado ou malformada", () => {
    expect(toCandidate(record({ dataEncerramentoProposta: "2026-12-01T09:00:00" }), today)).toBeNull();
    expect(toCandidate(record({ unidadeOrgao: { ufSigla: "RJ" } }), today)).toBeNull();
    expect(toCandidate(record({ situacaoCompraId: 4 }), today)).toBeNull();
    expect(toCandidate({}, today)).toBeNull();
  });
  it("chave separa compras do mesmo órgão e resiste à prorrogação", () => {
    const key = (o: Record<string, unknown> = {}) => dedupeKey(toCandidate(record(o), today)!);
    expect(key({ sequencialCompra: 11 })).not.toBe(key());
    expect(key({ dataEncerramentoProposta: "2027-02-01T09:00:00" })).toBe(key());
  });
  it("pagina, troca de modalidade e termina", async () => {
    const urls: string[] = [];
    const replies = [page([record()], 2), page([], 2), new Response(null, { status: 204 }), page([], 1), page([], 1)];
    const fetcher = (async (u: string) => { urls.push(u); return replies.shift()!; }) as typeof fetch;
    const scan = await scanPncp(START, { today, fetcher, pauseMs: 0, maxPages: 10 });
    expect(scan).toMatchObject({ next: null, limited: false, pages: 5 });
    expect(scan.candidates).toHaveLength(1);
    expect(urls[0]).toContain("dataFinal=20270424&uf=SP&codigoModalidadeContratacao=6&pagina=1");
  });
  it("no 429 guarda onde parou; outro erro falha", async () => {
    const replies = [page([], 3), new Response(null, { status: 429 })];
    const fetcher = (async () => replies.shift()!) as typeof fetch;
    expect(await scanPncp(START, { today, fetcher, pauseMs: 0 })).toMatchObject({ next: { modality: 0, page: 2 }, limited: true });
    await expect(scanPncp(START, { today, fetcher: (async () => new Response(null, { status: 500 })) as typeof fetch }))
      .rejects.toThrow("500");
  });
});
