import { describe, expect, it } from "vitest";
import { renderApproach } from "@/modules/crm/approach";

const v = { company: "Acme", event: "Expo", workspace: "Radar" };

describe("mensagem de abordagem", () => {
  it("usa o padrão quando o evento não tem texto", () => {
    const expected = "Olá! Sou da Radar. Vi que a Acme participa da Expo. Fazemos brindes personalizados para eventos. Posso enviar algumas opções?";
    for (const template of [null, undefined, "", "  \n "]) expect(renderApproach(template, v)).toBe(expected);
  });
  it("troca todas as ocorrências e mantém o que não conhece", () => {
    expect(renderApproach("{empresa}, {empresa}: {feira} / {minha_empresa} {outro}", v)).toBe("Acme, Acme: Expo / Radar {outro}");
  });
  it("sem evento, fala em feira do setor", () => {
    expect(renderApproach("Na {feira}", { ...v, event: null })).toBe("Na feira do setor");
  });
  it("não reinterpreta o conteúdo dos nomes", () => {
    expect(renderApproach("{empresa}", { ...v, company: "A$& {feira}" })).toBe("A$& {feira}");
  });
});
