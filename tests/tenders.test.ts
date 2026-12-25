import { describe, expect, it, vi } from "vitest";
import { fetchDetail, refFromUrl, scanTenders, START, toPublished } from "@/modules/tenders/pncp";
import { DEFAULT_TERMS, groundedRequirements, matchTerm, parseTerms } from "@/modules/tenders/rules";
import { alertClosing, loadTender, refreshTender, saveTenders, toOpportunity } from "@/modules/tenders/service";
import { jobs, TENDERS_KIND } from "@/modules/tenders/jobs";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

/** FIXTURE DE TESTE: formato da API do PNCP, com órgão e compra fictícios. */
const FIXTURE = {
  numeroControlePNCP: "00000000000191-1-000001/2026", anoCompra: 2026, sequencialCompra: 1,
  orgaoEntidade: { cnpj: "00000000000191", razaoSocial: "ÓRGÃO FICTÍCIO DE TESTE" },
  unidadeOrgao: { municipioNome: "São Paulo", ufSigla: "SP" },
  objetoCompra: "Aquisição de canetas e ecobags personalizadas (fixture de teste)",
  tipoInstrumentoConvocatorioCodigo: 2, dataPublicacaoPncp: "2026-12-20T10:00:00",
  dataEncerramentoProposta: "2027-01-10T09:00:00", valorTotalEstimado: 1500.5, situacaoCompraId: 1, situacaoCompraNome: "Divulgada no PNCP",
};
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

describe("regras de compras públicas", () => {
  it("casa termo como palavra inteira, no singular ou plural", () => {
    expect(matchTerm("Compra de CANETAS", DEFAULT_TERMS)).toBe("caneta");
    expect(matchTerm("Serviço de agendamento de kitnet", DEFAULT_TERMS)).toBeNull();
    expect(parseTerms("Brindes, brindes\nab; boné")).toEqual(["brindes", "boné"]);
  });
  it("converte o registro, em horário de Brasília e centavos", () => {
    expect(toPublished(FIXTURE)).toMatchObject({
      kind: "aviso", closes_at: "2027-01-10T12:00:00.000Z", estimated_cents: 150050, situation: null,
      url: "https://pncp.gov.br/app/editais/00000000000191/2026/1",
    });
    expect(toPublished({ ...FIXTURE, valorTotalEstimado: 0 })?.estimated_cents).toBeNull();
    expect(toPublished({ x: 1 })).toBeNull();
    expect(refFromUrl("https://exemplo.invalid/app/editais/00000000000191/2026/1")).toBeNull();
  });
  it("descarta requisito sem trecho no texto", () => {
    const found = [
      { category: "entrega" as const, text: "Entrega em 30 dias", quote: "entrega em até 30 dias" },
      { category: "habilitacao" as const, text: "Certidão inventada", quote: "exige certidão municipal" },
    ];
    expect(groundedRequirements("A entrega em até  30 dias corridos.", "Edital p.3", found).map((r) => r.text)).toEqual(["Entrega em 30 dias"]);
  });
  it("lê a lista pelo endpoint oficial e para no 429", async () => {
    const urls: string[] = [];
    const fetcher = vi.fn(async (url) => { urls.push(String(url)); return urls.length === 1 ? json({ data: [FIXTURE], totalPaginas: 2 }) : new Response(null, { status: 429 }); });
    const scan = await scanTenders(START, { today: "2026-12-25", terms: DEFAULT_TERMS, pauseMs: 0, fetcher: fetcher as typeof fetch });
    expect(urls[0]).toContain("/api/consulta/v1/contratacoes/proposta?dataFinal=2027");
    expect(scan).toMatchObject({ limited: true, pages: 1, next: { modality: 0, page: 2 } });
    expect(scan.found).toHaveLength(1);
  });
  it("lê itens e documentos e não publica valor sigiloso", async () => {
    const fetcher = (async (url: string) => String(url).includes("/itens")
      ? json([{ numeroItem: 1, descricao: "Caneta", quantidade: 100, unidadeMedida: "UN", valorTotal: 200, orcamentoSigiloso: true }])
      : String(url).includes("/arquivos")
        ? json([{ titulo: "Edital", url: "https://pncp.gov.br/pncp-api/v1/x/1", statusAtivo: true }, { titulo: "Fora", url: "https://exemplo.invalid/a" }])
        : json(FIXTURE)) as typeof fetch;
    const d = await fetchDetail({ cnpj: "00000000000191", year: "2026", seq: "1" }, fetcher);
    expect(d.items[0]).toMatchObject({ quantity: 100, total_cents: null, confidential: true });
    expect(d.documents.map((x) => x.title)).toEqual(["Edital"]);
  });
});

describe("editais no banco", () => {
  it("deduplica, registra alteração, cria oportunidade uma vez e alerta o fechamento uma vez", async () => {
    const pg = await freshDb();
    const { ws } = await seedWorkspace(pg, "lic");
    await pg.query("insert into funnel_stages (workspace_id,name,kind,position) values ($1,'Nova','open',1) on conflict do nothing", [ws]);
    const db = pgClient(pg);
    const p = toPublished(FIXTURE)!;
    expect(await saveTenders(db, ws, [p])).toEqual({ created: 1, changed: 0 });
    expect(await saveTenders(db, ws, [p])).toEqual({ created: 0, changed: 0 });
    const id = (await pg.query<{ id: string; unknowns: string[] }>("select id,unknowns from public_tenders")).rows[0].id;

    const opp = await toOpportunity(db, ws, id);
    expect(opp).toMatchObject({ created: true });
    expect(await toOpportunity(db, ws, id)).toMatchObject({ created: false });
    const tasks = async () => (await pg.query<{ title: string }>("select title from tasks order by created_at")).rows.map((t) => t.title);
    expect(await tasks()).toHaveLength(1);

    expect(await saveTenders(db, ws, [{ ...p, closes_at: "2027-01-12T12:00:00.000Z" }])).toEqual({ created: 0, changed: 1 });
    expect((await tasks())[1]).toContain("Edital alterado");
    const now = new Date("2027-01-09T12:00:00Z");
    expect(await alertClosing(db, ws, now)).toBe(1);
    expect(await alertClosing(db, ws, now)).toBe(0);

    const fetcher = (async (url: string) => String(url).includes("/itens") ? json([{ numeroItem: 1, descricao: "Caneta", quantidade: 10 }])
      : String(url).includes("/arquivos") ? json([]) : json({ ...FIXTURE, situacaoCompraId: 2, situacaoCompraNome: "Revogada" })) as typeof fetch;
    await refreshTender(db, ws, id, fetcher);
    const t = (await loadTender(db, ws, id))!;
    expect((t.changes as { field: string }[]).map((c) => c.field)).toContain("situation");
    expect(t.items).toHaveLength(1);
  });
});

describe("job de compras públicas", () => {
  it("não agenda nada sem o agente habilitado", async () => {
    const pg = await freshDb();
    const { ws } = await seedWorkspace(pg, "off");
    const db = pgClient(pg);
    await jobs.schedule!(db);
    await pg.query("insert into agent_configs (workspace_id,agent,enabled) values ($1,'tenders',false)", [ws]);
    await jobs.schedule!(db);
    expect((await pg.query("select 1 from jobs where kind=$1", [TENDERS_KIND])).rows).toEqual([]);
  });
});
