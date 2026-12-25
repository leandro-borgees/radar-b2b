import { describe, expect, it } from "vitest";
import { contextualApproach, renderApproach } from "@/modules/crm/approach";

const v = { company: "Acme", event: "Expo", workspace: "Radar" };

describe("mensagem de abordagem", () => {
  it("usa o padrão da feira quando o evento não tem texto", () => {
    const expected = "Olá! Sou da Radar. Vi que a Acme participa da Expo. Fazemos brindes personalizados para eventos. Posso enviar algumas opções?";
    for (const template of [null, undefined, "", "  \n "]) expect(renderApproach(template, v)).toBe(expected);
  });
  it("troca todas as ocorrências e mantém o que não conhece", () => {
    expect(renderApproach("{empresa}, {empresa}: {feira} / {minha_empresa} {outro}", v)).toBe("Acme, Acme: Expo / Radar {outro}");
  });
  it("sem evento, não presume feira", () => {
    for (const template of [null, "Na {feira}"]) {
      expect(renderApproach(template, { ...v, event: null })).not.toMatch(/feira|participa/i);
    }
  });
  it("não reinterpreta o conteúdo dos nomes", () => {
    expect(renderApproach("{empresa}", { ...v, company: "A$& {feira}" })).toBe("A$& {feira}");
  });
});

describe("abordagem por contexto", () => {
  const base = { company: "Acme", workspace: "Radar" };
  const kind = (x: Partial<Parameters<typeof contextualApproach>[0]>) => contextualApproach({ ...base, ...x }).kind;
  it("escolhe pelo fato", () => {
    expect(kind({ event: { name: "Expo", evidence: "link" } })).toBe("fair");
    expect(kind({ confirmedSignal: { kind: "inauguration", evidence: "notícia" } })).toBe("inauguration");
    expect(kind({ department: "rh" })).toBe("onboarding");
    expect(kind({ segment: "Imobiliária" })).toBe("real_estate");
    expect(kind({ segment: "Agência de publicidade" })).toBe("agency");
    expect(kind({ inbound: true, event: { name: "Expo", evidence: "link" } })).toBe("inbound");
    expect(kind({ purpose: "proposal", inbound: true })).toBe("proposal");
  });
  it("sem fato comprovado não presume nada e informa a base", () => {
    const a = contextualApproach(base);
    expect(a.kind).toBe("neutral");
    expect(a.text).not.toMatch(/feira|inaugura|evento|contratad|\{/i);
    expect(a.evidence).toContain("Nenhum fato");
    expect(kind({ confirmedSignal: { kind: "news", evidence: "x" } })).toBe("neutral");
  });
  it("respeita o texto próprio da feira comprovada", () => {
    expect(contextualApproach({ ...base, event: { name: "Expo", evidence: "l", template: "Até a {feira}, {empresa}!" } }).text).toBe("Até a Expo, Acme!");
  });
});
