import { describe, expect, it, vi } from "vitest";
import { companySchema, contactSchema, exceptionSchema, inviteSchema } from "@/modules/crm/schemas";
import { loadCentral, loadIndicators } from "@/app/(app)/hoje/data";
import { buildQueue, duplicates, filterItems, oppItem, sortItems, type CentralOpp, type QueueRow } from "@/modules/crm/queue";
import { createOpportunity } from "@/modules/crm/service";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";
import {
  csvCell, detectFile, inviteState, isoToZoned, safeFileName, searchTerm, stagesProblem, toCsv, viability, waLink, zonedToIso,
} from "@/modules/crm/util";

vi.mock("@/modules/ads/conversions", () => ({ queueConversion: vi.fn() }));
vi.mock("@/modules/whatsapp/sequences", () => ({ stopSequences: vi.fn() }));

const UUID = "3f2b8c1e-9a4d-4e6b-8f1a-2c3d4e5f6a7b";

describe("CSV", () => {
  it("neutraliza fórmulas", () => {
    for (const v of ["=1+1", "+55", "-2", "@cmd", "  =x", "\tx", "\rx"]) expect(csvCell(v).startsWith("\"'")).toBe(true);
    expect(csvCell("Gráfica")).toBe('"Gráfica"');
  });
  it("escapa aspas e inclui BOM", () => {
    expect(csvCell('a "b"')).toBe('"a ""b"""');
    expect(toCsv(["N"], [[null], [["a", "b"]]])).toBe('\uFEFF"N"\r\n""\r\n"a | b"');
  });
});

describe("busca e anexos", () => {
  it("impede injeção no filtro or() e escapa curingas", () => {
    expect(searchTerm("a,id.eq.1),(b")).not.toMatch(/[,()]/);
    expect(searchTerm("100%_")).toBe("100\\%\\_");
    expect(searchTerm(["x"])).toBe("");
  });
  it("reconhece o tipo pelo conteúdo, não pelo nome", () => {
    expect(detectFile(new TextEncoder().encode("%PDF-1.7"))?.mime).toBe("application/pdf");
    expect(detectFile(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))?.ext).toBe("jpg");
    expect(detectFile(new TextEncoder().encode("<svg onload=x>"))).toBeNull();
    expect(safeFileName("../../Orçamento final.exe", "pdf")).toBe("Orcamento-final.pdf");
  });
});

describe("prazos e funil", () => {
  it("converte horário da operação ida e volta", () => {
    expect(zonedToIso("2026-12-20T09:00", "America/Sao_Paulo")).toBe("2026-12-20T12:00:00.000Z");
    expect(isoToZoned("2026-12-20T12:00:00Z", "America/Sao_Paulo")).toBe("2026-12-20T09:00");
    expect(zonedToIso("amanhã", "America/Sao_Paulo")).toBeNull();
  });
  it("estima viabilidade pelas regras comerciais", () => {
    expect(viability("2026-12-30", "2026-12-20", { quote_days: 2, art_days: 3, supply_days: 7 }))
      .toEqual({ needed: 12, available: 10, ok: false });
    expect(viability(null, "2026-12-20", {}).ok).toBeNull();
  });
  it("mantém o funil utilizável", () => {
    expect(stagesProblem([{ kind: "open" }, { kind: "won" }, { kind: "lost" }])).toBeNull();
    expect(stagesProblem([{ kind: "won" }, { kind: "open" }, { kind: "lost" }])).toContain("primeira");
    expect(stagesProblem([{ kind: "open" }, { kind: "won" }])).toContain("perda");
  });
  it("monta o link do WhatsApp com o rascunho codificado", () =>
    expect(waLink("5511999998888", "Olá & até")).toBe("https://wa.me/5511999998888?text=Ol%C3%A1%20%26%20at%C3%A9"));
});

describe("convites e validação", () => {
  it("expira e revoga", () => {
    const base = { accepted_at: null, revoked_at: null, expires_at: "2026-12-21T00:00:00Z" };
    const now = new Date("2026-12-20T00:00:00Z");
    expect(inviteState(base, now)).toBe("pending");
    expect(inviteState(base, new Date("2026-12-21T00:00:00Z"))).toBe("expired");
    expect(inviteState({ ...base, revoked_at: "x" }, now)).toBe("revoked");
    expect(inviteState({ ...base, accepted_at: "x" }, now)).toBe("accepted");
  });
  it("exige parceiro somente para o papel de parceiro", () => {
    const invite = { email: " A@B.com ", days: "7" };
    expect(inviteSchema.safeParse({ ...invite, role: "partner", partner_id: "" }).success).toBe(false);
    expect(inviteSchema.safeParse({ ...invite, role: "sales", partner_id: UUID }).success).toBe(false);
    expect(inviteSchema.parse({ ...invite, role: "sales", partner_id: "" }).email).toBe("a@b.com");
  });
  it("normaliza empresa e contato", () => {
    const c = companySchema.parse({ name: "Acme", document: "12.345.678/0001-90", domain: "https://www.Acme.com.br/x", city: "", state: "sp", aliases: "A; B" });
    expect(c).toMatchObject({ document: "12345678000190", domain: "acme.com.br", state: "SP", aliases: ["A", "B"] });
    expect(contactSchema.parse({ name: "Ana", phone: "(11) 99999-8888", source: "feira" }).phone).toBe("5511999998888");
    expect(contactSchema.safeParse({ name: "Ana", phone: "123", source: "feira" }).success).toBe(false);
  });
  it("exige justificativa na exceção", () =>
    expect(exceptionSchema.safeParse({ company_id: UUID, justification: "curta", days: "30" }).success).toBe(false));
});

describe("carteira protegida", () => {
  it("não cria prospecção de conta protegida", async () => {
    const from = vi.fn();
    const db = { rpc: vi.fn().mockResolvedValue({ data: true, error: null }), from };
    const r = await createOpportunity(db as never, "ws", { title: "t", signal: "observed_participation", signalReason: "r", companyId: UUID });
    expect(r).toEqual({ blocked: true });
    expect(from).not.toHaveBeenCalled();
  });
});

describe("fila e central comercial", () => {
  const row = (id: string, o: Partial<QueueRow> = {}): QueueRow =>
    ({ id, title: id, company_id: null, owner_id: null, next_action_at: null, companies: null, events: null, ...o });
  const now = new Date("2027-01-04T15:00:00Z");
  const run = (rows: QueueRow[]) => buildQueue(rows, { contact: "todos", owner: "todas" }, "u", now).map((r) => r.id);

  it("ordena inbound, prioridade manual e score; bloqueio vence tudo", () => {
    expect(run([
      row("c", { score: 40 }), row("a", { score: 90 }), row("manual", { score: 10, manual_priority: 1 }),
      row("inbound", { signal: "quote_received", created_at: "2027-01-04T14:00:00Z" }),
      row("bloqueada", { score: 99, manual_priority: 1, score_detail: { blocks: ["opt-out"] } }),
    ])).toEqual(["inbound", "manual", "a", "c"]);
  });

  const opp = (id: string, o: Partial<CentralOpp> = {}): CentralOpp => ({
    id, title: id, company_id: null, contact_id: null, event_id: null, owner_id: null, stage_name: "Oportunidade",
    signal: "observed_participation", signal_reason: "r", dedupe_key: null, first_origin: null, created_at: "2027-01-01T12:00:00Z",
    inbound_at: null, first_response_at: null, next_action: null, next_action_at: null, desired_delivery: null, approach_by: null,
    manual_priority: null, priority_reason: null, score: null, score_class: null, score_coverage: null, scored_at: null,
    score_detail: null, companyName: null, contactName: null, lastActivityAt: null, taskDueAt: null, hasProposal: false, ...o,
  });
  const x = { now, timeZone: "America/Sao_Paulo", dup: new Set<string>(), leadDays: 24 };

  it("detecta pendências e separa seções", () => {
    const dup = duplicates([opp("1", { company_id: "e" }), opp("2", { company_id: "e" }), opp("3")]);
    expect([...dup]).toEqual(["1", "2"]);
    const item = oppItem(opp("1", { created_at: "2026-11-01T00:00:00Z", desired_delivery: "2027-01-10" }), { ...x, dup });
    expect(item.alerts).toEqual(["sem_acao", "duplicada", "estagnada", "prazo", "score_velho"]);
    expect(item.sections).toEqual(["prospeccao"]);
    const inbound = oppItem(opp("i", { signal: "quote_received", created_at: "2027-01-04T12:00:00Z" }), x);
    expect(inbound.sections).toContain("inbound");
    expect(inbound.sla?.state).toBe("overdue");
  });
  it("filtra por seção, sem evento e responsável; bloqueada vai para o fim", () => {
    const items = sortItems([
      oppItem(opp("bloq", { score: 99, score_detail: { blocks: ["x"] } }), x),
      oppItem(opp("feira", { event_id: "ev", score: 10 }), x),
      oppItem(opp("minha", { owner_id: "u", score: 50 }), x),
    ]);
    expect(items.map((i) => i.key)).toEqual(["minha", "feira", "bloq"]);
    expect(filterItems(items, { event: "sem" }, "u").map((i) => i.key)).toEqual(["minha", "bloq"]);
    expect(filterItems(items, { owner: "eu" }, "u").map((i) => i.key)).toEqual(["minha"]);
    expect(filterItems(items, { alert: "bloqueada" }, "u").map((i) => i.key)).toEqual(["bloq"]);
  });
});

describe("central no banco", () => {
  it("mostra oportunidade sem evento e sem empresa, além de sinais", async () => {
    const pg = await freshDb();
    const { ws } = await seedWorkspace(pg, "central");
    const stage = (await pg.query<{ id: string }>(
      "insert into funnel_stages (workspace_id,name,kind,position) values ($1,'Oportunidade','open',1) returning id", [ws])).rows[0].id;
    await pg.query("insert into opportunities (workspace_id,stage_id,title,signal_reason) values ($1,$2,'Pedido avulso','indicação')", [ws, stage]);
    await pg.query("insert into signals (workspace_id,kind,company_name,description,source_name,dedupe_key) values ($1,'inauguration','Loja Nova','abre em breve','site','k')", [ws]);
    const db = pgClient(pg);
    const workspace = { id: ws, timezone: "America/Sao_Paulo", commercial_rules: {} };
    const items = await loadCentral(db, workspace);
    expect(items.map((i) => i.title).sort()).toEqual(["Loja Nova", "Pedido avulso"]);
    const ind = await loadIndicators(db, workspace);
    expect(ind).toMatchObject({ companies: 0, contacts: 0, contacted: 0, responseMinutes: null });
    // Contagens no banco: todos os contatos entram no total; só empresa com contato utilizável conta.
    const add = async (table: string, row: object) => {
      const r = await db.from(table).insert({ workspace_id: ws, ...row }).select("id").single();
      expect(r.error).toBeNull();
      return (r.data as { id: string }).id;
    };
    const acme = await add("companies", { name: "ACME" });
    await add("companies", { name: "Sem contato" });
    await add("contacts", { company_id: acme, name: "Ana", email: "ana@teste.invalid", source: "teste" });
    await add("contacts", { company_id: acme, name: "Bia", phone: "11999990000", source: "teste" });
    await add("contacts", { name: "Avulso", email: "avulso@teste.invalid", source: "teste" });
    expect(await loadIndicators(db, workspace)).toMatchObject({ companies: 2, contacts: 3, companiesWithContact: 1 });
  }, 60_000);
});
