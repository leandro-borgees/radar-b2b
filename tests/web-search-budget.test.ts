import { describe, expect, it } from "vitest";
import { resolveMaxSearches } from "@/modules/intel/web-search";

describe("resolveMaxSearches", () => {
  it("usa o padrão (4) para agentes comuns sem RESEARCH_MAX_SEARCHES configurado", () => {
    expect(resolveMaxSearches("researcher", undefined)).toBe(4);
    expect(resolveMaxSearches(undefined, undefined)).toBe(4);
  });

  it("usa um teto menor (2) para o agente de prospecção: termo já é bem específico", () => {
    expect(resolveMaxSearches("prospecting", undefined)).toBe(2);
  });

  it("RESEARCH_MAX_SEARCHES, quando válido, sobrepõe os dois", () => {
    expect(resolveMaxSearches("prospecting", "6")).toBe(6);
    expect(resolveMaxSearches("researcher", "1")).toBe(1);
  });

  it("ignora valor de ambiente inválido (não inteiro, <=0 ou >10) e volta ao padrão por agente", () => {
    expect(resolveMaxSearches("prospecting", "0")).toBe(2);
    expect(resolveMaxSearches("prospecting", "99")).toBe(2);
    expect(resolveMaxSearches("researcher", "abc")).toBe(4);
  });
});
