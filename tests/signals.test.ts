import { describe, expect, it } from "vitest";
import { manualConnector } from "@/modules/signals/connectors";
import { classifyFront, dedupe, dedupeKey, EVENT_KINDS, KINDS, occasionDate, quality, reason, toOpportunity } from "@/modules/signals/signal";
import { suggestContactMessage } from "../src/modules/signals/contact";

const base = { kind: "inauguration", companyName: "Padaria São João Ltda", description: "Nova loja", occursOn: "2027-03-10" };
const one = async (over: Record<string, unknown> = {}) => (await manualConnector.collect({ ...base, ...over }))[0];

describe("classifyFront", () => {
  it("licitação pública é sempre a própria frente", () => {
    expect(classifyFront("public_purchase")).toBe("public_purchase");
  });
  it("ocasião futura (feira, inauguração, aniversário etc.) é sinal antecipado", () => {
    for (const k of ["fair", "organizer", "sponsor", "exhibiting", "convention", "inauguration", "launch", "expansion", "anniversary"] as const) {
      expect(classifyFront(k)).toBe("signal");
    }
  });
  it("contato direto, indicação e o resto são demanda explícita", () => {
    for (const k of ["inbound", "referral", "repurchase", "ad_lead", "news", "other", "partnership"] as const) {
      expect(classifyFront(k)).toBe("explicit");
    }
  });
});

describe("sinais", () => {
  it("normaliza o cadastro manual", async () => {
    const c = await one({ occursOn: "10/03/2027", city: "  ", score: "" });
    expect(c).toMatchObject({ occursOn: "2027-03-10", city: null, score: null, sourceName: "Cadastro manual", sourceUrl: null });
  });
  it("recusa link, data e nota inválidos", async () => {
    await expect(one({ sourceUrl: "javascript:alert(1)" })).rejects.toThrow();
    await expect(one({ occursOn: "31/02/2027" })).rejects.toThrow();
    await expect(one({ score: "101" })).rejects.toThrow();
    await expect(one({ companyName: " " })).rejects.toThrow();
  });
  it("ignora acento, sufixo e fonte na chave; separa tipo e data", async () => {
    const key = dedupeKey(await one());
    expect(dedupeKey(await one({ companyName: "PADARIA SAO JOAO", sourceUrl: "https://a.com", description: "Outro texto" }))).toBe(key);
    expect(dedupeKey(await one({ kind: "launch" }))).not.toBe(key);
    expect(dedupeKey(await one({ occursOn: "2027-03-11" }))).not.toBe(key);
  });
  it("sem data, não junta fatos diferentes", async () => {
    const a = await one({ occursOn: "" });
    expect(dedupeKey(await one({ occursOn: "", description: "Festa de fim de ano" }))).not.toBe(dedupeKey(a));
  });
  it("não junta empresas cujo nome normalizado fica vazio", async () => {
    expect(dedupeKey(await one({ companyName: "ME" }))).not.toBe(dedupeKey(await one({ companyName: "SA" })));
  });
  it("remove repetidos do lote", async () => {
    expect(dedupe([await one(), await one({ companyName: "Padaria Sao Joao" })])).toHaveLength(1);
  });
  it("traduz todos os tipos para o funil", () => {
    for (const k of KINDS) expect(toOpportunity(k).signal).toBeTruthy();
    expect(toOpportunity("public_purchase").signal).toBe("public_request");
    expect(toOpportunity("ad_lead")).toEqual({ signal: "confirmed_interest", inbound: true, channel: "unknown" });
  });
  it("calcula a qualidade e preserva o link no motivo", () => {
    expect([quality(80, false), quality(50, false), quality(10, true), quality(null, true), quality(null, false)])
      .toEqual(["high", "medium", "low", "medium", "low"]);
    const text = reason({ kind: "launch", description: "x".repeat(900), occurs_on: "2027-03-10", source_name: "Site", source_url: "https://a.com/n" });
    expect(text).toHaveLength(500);
    expect(text).toContain("https://a.com/n");
    expect(text).toContain("10/03/2027");
  });
  it("só gera prazo para ocasião de hoje em diante", () => {
    expect(occasionDate("inauguration", "2027-03-10", "2026-12-25")).toBe("2027-03-10");
    expect(occasionDate("anniversary", "2026-12-25", "2026-12-25")).toBe("2026-12-25");
    expect(occasionDate("launch", "2026-12-24", "2026-12-25")).toBeNull();
    expect(occasionDate("ad_lead", "2027-03-10", "2026-12-25")).toBeNull();
    expect(occasionDate("campaign", null, "2026-12-25")).toBeNull();
  });
});

describe("contexto de evento e mensagem sugerida", () => {
  it("cita o evento quando houver", () => {
    const msg = suggestContactMessage({ companyName: "Gráfica Sol", description: "Vai expor na feira.",
      event: { name: "Feira de Brindes 2027", occursOn: "2027-03-10", city: "São Paulo" } });
    expect(msg).toContain("Gráfica Sol");
    expect(msg).toContain("Feira de Brindes 2027");
  });
  it("sem evento, usa só a empresa e a descrição do sinal", () => {
    const msg = suggestContactMessage({ companyName: "Padaria Nova", description: "Vai inaugurar a segunda unidade.", event: null });
    expect(msg).toContain("Padaria Nova");
    expect(msg).toContain("inaugurar a segunda unidade");
    expect(msg).not.toMatch(/null|undefined/);
  });
  it("EVENT_KINDS cobre os tipos de participação em evento, não ocasiões próprias da empresa", () => {
    expect(EVENT_KINDS).toEqual(expect.arrayContaining(["exhibiting", "fair", "sponsor", "organizer", "convention", "university"]));
    expect(EVENT_KINDS).not.toContain("anniversary");
    expect(EVENT_KINDS).not.toContain("campaign");
  });
});
