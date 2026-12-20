import { describe, expect, it, vi } from "vitest";
import { companySchema, contactSchema, exceptionSchema, inviteSchema } from "@/modules/crm/schemas";
import { createOpportunity } from "@/modules/crm/service";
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
