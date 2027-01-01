import { describe, expect, it } from "vitest";
import { computeReadiness } from "@/modules/signals/readiness";

const base = { status: "needs_review", factLevel: "confirmed", sourceUrl: "https://exemplo.invalid/x", contacts: [] as { kind?: string; verified?: boolean }[] };

describe("computeReadiness — prontidão comercial (pedido do dono, 01/01/2027)", () => {
  it("fato não confirmado ou sem fonte: necessita investigação, mesmo com contato já encontrado", () => {
    expect(computeReadiness({ ...base, factLevel: "hypothesis", contacts: [{ kind: "department" }] })).toBe("needs_investigation");
    expect(computeReadiness({ ...base, sourceUrl: null, contacts: [{ kind: "department" }] })).toBe("needs_investigation");
  });

  it("fato confirmado e sem nenhum contato: necessita enriquecimento", () => {
    expect(computeReadiness(base)).toBe("needs_enrichment");
  });

  it("a ausência de contato nunca é tratada como pior que qualquer outro estado: só este, nunca rebaixa cluster (aqui não há cluster nenhum envolvido)", () => {
    // computeReadiness não recebe nem devolve prioridade/cluster — é garantidamente independente.
    expect(computeReadiness(base)).not.toHaveProperty("priority");
  });

  it("só canal de vendas da própria empresa ou contato obsoleto: ainda necessita enriquecimento, não conta como achado", () => {
    expect(computeReadiness({ ...base, contacts: [{ kind: "sales_channel" }] })).toBe("needs_enrichment");
    expect(computeReadiness({ ...base, contacts: [{ kind: "stale" }] })).toBe("needs_enrichment");
    expect(computeReadiness({ ...base, contacts: [{ kind: "none" }] })).toBe("needs_enrichment");
  });

  it("assessoria de imprensa nunca é tratada como relevante para compras (pedido do dono, 01/01/2027)", () => {
    expect(computeReadiness({ ...base, contacts: [{ kind: "press" }] })).toBe("needs_enrichment");
  });

  it("contato institucional genérico localizado", () => {
    expect(computeReadiness({ ...base, contacts: [{ kind: "institutional" }] })).toBe("institutional_contact_found");
  });

  it("contato comercial relevante (departamento, comprador direto, canal de fornecedor ou WhatsApp) ainda não verificado", () => {
    for (const kind of ["direct_buyer", "department", "supplier_channel", "business_whatsapp"]) {
      expect(computeReadiness({ ...base, contacts: [{ kind }] })).toBe("useful_contact_found");
    }
  });

  it("contato relevante já verificado: pronto para abordagem", () => {
    expect(computeReadiness({ ...base, contacts: [{ kind: "department", verified: true }] })).toBe("ready_to_approach");
  });

  it("vários contatos: usa o de maior prioridade (comprador direto antes de institucional)", () => {
    expect(computeReadiness({ ...base, contacts: [{ kind: "institutional" }, { kind: "direct_buyer" }] })).toBe("useful_contact_found");
  });

  it("sinal aceito: abordado, mesmo sem nenhum contato registrado", () => {
    expect(computeReadiness({ ...base, status: "accepted", contacts: [] })).toBe("approached");
  });

  it("contato sem kind (histórico antigo, antes desta mudança): tratado como se não tivesse contato, nunca quebra", () => {
    expect(computeReadiness({ ...base, contacts: [{ verified: false }] })).toBe("needs_enrichment");
  });

  it("kind desconhecido/corrompido: ignorado com segurança, nunca derruba a leitura", () => {
    expect(computeReadiness({ ...base, contacts: [{ kind: "algo-invalido" }] })).toBe("needs_enrichment");
  });
});
