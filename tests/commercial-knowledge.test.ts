import { describe, expect, it } from "vitest";
import {
  buildGuidance, CLASSIFIED_EXAMPLES, ENTITY_ROLES, EVAL_WEIGHTS, FALSE_POSITIVE_RULES, MANDATORY_CLUSTER_A_CRITERIA,
} from "@/modules/signals/commercial-knowledge";

describe("base de conhecimento comercial", () => {
  it("tem pelo menos 100 exemplos classificados, todos marcados como sintéticos", () => {
    expect(CLASSIFIED_EXAMPLES.length).toBeGreaterThanOrEqual(100);
    expect(CLASSIFIED_EXAMPLES.every((e) => e.synthetic === true)).toBe(true);
  });

  it("cobre casos positivos (A), negativos (descarte) e ambíguos", () => {
    const clusters = new Set(CLASSIFIED_EXAMPLES.map((e) => e.cluster));
    expect(clusters.has("A")).toBe(true);
    expect(clusters.has("descarte")).toBe(true);
    expect(CLASSIFIED_EXAMPLES.some((e) => e.ambiguous)).toBe(true);
  });

  it("diferencia comprador, fornecedor/concorrente, expositor, patrocinador, organizador e diretório", () => {
    const roles = ENTITY_ROLES.map((r) => r.role);
    for (const r of ["comprador", "fornecedor/concorrente", "expositor/patrocinador", "organizador", "diretório/calendário genérico"]) {
      expect(roles).toContain(r);
    }
  });

  it("tem regras de exclusão de falso positivo e pesos de avaliação somando 100", () => {
    expect(FALSE_POSITIVE_RULES.length).toBeGreaterThan(0);
    expect(Object.values(EVAL_WEIGHTS).reduce((a, b) => a + b, 0)).toBe(100);
  });

  it("critérios obrigatórios de cluster A citam evidência, nunca contato", () => {
    const text = MANDATORY_CLUSTER_A_CRITERIA.join(" ").toLowerCase();
    expect(text).toContain("fonte");
    expect(text).toMatch(/contato.*não reduz|não reduz.*contato/);
  });

  it("buildGuidance gera um texto não vazio citando papéis e falsos positivos", () => {
    const g = buildGuidance();
    expect(g.length).toBeGreaterThan(100);
    expect(g).toContain("organizador");
    expect(g).toContain("concorrente");
  });
});
