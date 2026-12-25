import { describe, expect, it } from "vitest";
import { decisionMakerProblem, departmentOf, effectiveKind, effectiveStatus, needsEnrichment } from "@/modules/contacts/classify";
import { emails, hits, officialSite, phones } from "@/modules/contacts/extract";
import { checkDomain, judgeEmail } from "@/modules/contacts/validate";
import { lookup } from "@/modules/contacts/find";

describe("contatos do site", () => {
  it("aceita e-mail do domínio, prioriza compras/marketing e ignora privacidade", () => {
    const html = 'privacidade@acme.com.br contato@acme.com.br marketing&#64;acme.com.br outro@agencia.com <a href="mailto:acme@gmail.com">x</a> logo@2x.png';
    expect(emails(html, "acme.com.br")).toEqual(["marketing@acme.com.br", "contato@acme.com.br", "acme@gmail.com"]);
  });
  it("lê tel, WhatsApp e número com DDD, sem confundir com CNPJ", () => {
    const html = '<a href="tel:+55 (19) 3232-1000">a</a> wa.me/5511998887766 (65) 99999-0000 CNPJ 12.345.678/0001-90';
    expect(phones(html)).toEqual(["5511998887766", "551932321000", "5565999990000"]);
  });
  it("descarta e-mail de dados ou imprensa e número de exemplo", () => {
    expect(emails("protecao.dados@a.com.br imprensa@a.com.br", "a.com.br")).toEqual([]);
    expect(phones("wa.me/5548900000000")).toEqual([]);
  });
  it("só assume o site quando há um único domínio externo", () => {
    const base = "https://feira.example.com/expositor/acme/";
    const one = '<a href="https://www.acme.com.br">s</a><a href="https://wa.me/5511">w</a><a href="https://instagram.com/acme">i</a>';
    expect(officialSite(one, base)).toBe("acme.com.br");
    expect(officialSite(one + '<a href="https://beta.com">b</a>', base)).toBeNull();
  });
  it("vai da página do expositor ao contato do site", async () => {
    const site: Record<string, string> = {
      "https://f.example.com/e/acme": '<a href="https://acme.com.br">site</a>',
      "https://acme.com.br/": '<a href="/contato">Contato</a>',
      "https://acme.com.br/contato": "vendas@acme.com.br (11) 3000-0000",
    };
    const get = async (url: string) => { if (!(url in site)) throw new Error("404"); return { url, text: site[url] }; };
    expect(await lookup({ domain: null, pages: ["https://f.example.com/e/acme"] }, get))
      .toMatchObject({ domain: "acme.com.br", email: "vendas@acme.com.br", phone: "551130000000" });
  });
});

describe("classificação e validação", () => {
  it("identifica departamento pela caixa, sem deduzir pessoa", () => {
    expect(["compras@a.com", "mkt.sp@a.com", "eventos@a.com", "rh@a.com", "financeiro@a.com"].map(departmentOf))
      .toEqual(["compras", "marketing", "eventos", "rh", "administrativo"]);
    expect(departmentOf("joao.silva@a.com")).toBeNull();
    expect(departmentOf("comprasnet-x@a.com")).toBeNull();
    expect(emails("rh@a.com.br curriculo@a.com.br", "a.com.br")).toEqual(["rh@a.com.br"]);
  });
  it("cada valor guarda a página e o modo em que apareceu", () => {
    const found = hits([
      { url: "https://a.com.br/contato", text: '<a href="mailto:compras@a.com.br">c</a> Comercial: <a href="tel:1133334444">ligar</a>' },
      { url: "https://a.com.br/", text: "marketing@a.com.br https://wa.me/5511999998888" },
    ], "a.com.br");
    expect(found.map((h) => [h.value, h.method, h.pageUrl.endsWith("contato"), h.commercial])).toEqual([
      ["compras@a.com.br", "mailto", true, false], ["marketing@a.com.br", "text", false, false],
      ["551133334444", "tel", true, true], ["5511999998888", "wa_link", false, false],
    ]);
  });
  it("WhatsApp confirmado só com permissão registrada; decisor só com fonte", () => {
    const base = { kind: "general" as const, email: null, department: null, phone: "5511999998888",
      whatsapp_permission: "unknown", permission_source: null, permission_at: null };
    expect(effectiveKind(base)).toBe("general");
    expect(effectiveKind({ ...base, whatsapp_permission: "marketing" })).toBe("general");
    expect(effectiveKind({ ...base, whatsapp_permission: "marketing", permission_source: "feira", permission_at: "2026-01-01" })).toBe("whatsapp_confirmed");
    expect(effectiveKind({ ...base, kind: "whatsapp_confirmed", whatsapp_permission: "opted_out" })).toBe("general");
    expect(decisionMakerProblem({ name: "Contato geral", jobTitle: "Gerente", sourceUrl: "https://a.com/x" })).toBeTruthy();
    expect(decisionMakerProblem({ name: "Ana Souza", jobTitle: "Gerente de compras", sourceUrl: "" })).toBeTruthy();
    expect(decisionMakerProblem({ name: "Ana Souza", jobTitle: "Gerente de compras", sourceUrl: "https://a.com.br/equipe" })).toBeNull();
  });
  it("falha de DNS não invalida; domínio sem correio invalida", async () => {
    const fail = (code: string) => async () => { throw Object.assign(new Error(code), { code }); };
    expect(await checkDomain("a.com", { mx: fail("ETIMEOUT"), address: fail("ETIMEOUT") })).toBe("unknown");
    expect(await checkDomain("a.com", { mx: fail("ENOTFOUND"), address: fail("ENOTFOUND") })).toBe("none");
    expect(await checkDomain("a.com", { mx: async () => [{ exchange: "" }], address: async () => ["1.1.1.1"] })).toBe("none");
    expect(await checkDomain("a.com", { mx: fail("ENODATA"), address: async () => ["1.1.1.1"] })).toBe("address_only");
    expect(judgeEmail("x@a.com", "a.com", "unknown").status).toBe("discovered");
    expect(judgeEmail("x@a.com", "a.com", "mx").status).toBe("probable");
    expect(judgeEmail("x@a.com", "a.com", "none").status).toBe("invalid");
  });
  it("antigo vira desatualizado e invalidado não conta como aproveitável", () => {
    const now = new Date("2026-12-25T00:00:00Z");
    const c = { status: "probable" as const, created_at: "2026-01-01T00:00:00Z", validated_at: null, validation_level: null, email: "a@b.com", phone: null };
    expect(effectiveStatus(c, null, now)).toBe("outdated");
    expect(effectiveStatus(c, "2026-12-01T00:00:00Z", now)).toBe("probable");
    expect(needsEnrichment([{ ...c, status: "invalid", created_at: now.toISOString() }], now)).toBe(true);
    const seen = { ...c, lastSeen: "2026-12-01T00:00:00Z" };
    expect(needsEnrichment([seen], now)).toBe(true); // falta telefone
    expect(needsEnrichment([{ ...seen, phone: "551133334444" }], now)).toBe(false);
  });
});
