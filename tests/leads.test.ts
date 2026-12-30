import { describe, expect, it } from "vitest";
import {
  canApproach, contactTier, fairProximity, hasContact, humanSegment, isNewWithin, isUnapproached, leadState,
} from "@/modules/leads/lead";

describe("tem contato × pode abordar", () => {
  it("telefone sem permissão registrada conta como contato, mas não como abordável", () => {
    const contacts = [{ email: null, phone: "5511999990000", status: "validated", whatsapp_permission: "unknown" }];
    expect(hasContact(contacts)).toBe(true);
    expect(canApproach(contacts)).toBe(false);
  });

  it("telefone descadastrado não conta nem como contato utilizável", () => {
    const contacts = [{ email: null, phone: "5511999990000", status: "invalid", whatsapp_permission: "marketing" }];
    expect(hasContact(contacts)).toBe(false);
    expect(canApproach(contacts)).toBe(false);
  });

  it("telefone com permissão de marketing pode ser abordado", () => {
    const contacts = [{ email: null, phone: "5511999990000", status: "validated", whatsapp_permission: "marketing" }];
    expect(canApproach(contacts)).toBe(true);
  });

  it("e-mail utilizável já pode ser abordado, sem exigir permissão de WhatsApp", () => {
    const contacts = [{ email: "contato@empresa.com", phone: null, status: "discovered", whatsapp_permission: "unknown" }];
    expect(canApproach(contacts)).toBe(true);
  });

  it("contactTier separa os 3 contadores que reconciliam com o total", () => {
    expect(contactTier([{ email: "c@e.com", phone: null, status: "discovered" }])).toBe("pode_abordar");
    expect(contactTier([{ email: null, phone: "5511999990000", status: "validated", whatsapp_permission: "unknown" }])).toBe("tem_sem_permissao");
    expect(contactTier([])).toBe("sem_contato");
    expect(contactTier([{ email: null, phone: "5511999990000", status: "invalid" }])).toBe("sem_contato");
  });
});

describe("estado único do lead", () => {
  it("tarefa vencida sozinha não torna o lead 'abordado'", () => {
    expect(leadState({ stageKind: "open", firstResponseAt: null, approached: false })).toBe("novo");
  });
  it("só conta 'abordado' com contato registrado de verdade", () => {
    expect(leadState({ stageKind: "open", firstResponseAt: null, approached: true })).toBe("abordado");
  });
  it("resposta do cliente tem prioridade sobre 'abordado'", () => {
    expect(leadState({ stageKind: "open", firstResponseAt: "2027-01-01", approached: true })).toBe("respondeu");
  });
  it("etapa de perda sempre vira 'descartado', mesmo com resposta registrada", () => {
    expect(leadState({ stageKind: "lost", firstResponseAt: "2027-01-01", approached: true })).toBe("descartado");
  });
  it("isUnapproached só é verdadeiro para 'novo'", () => {
    expect(isUnapproached("novo")).toBe(true);
    expect(isUnapproached("abordado")).toBe(false);
  });
});

describe("ramo humanizado", () => {
  it("nunca mostra CNAE cru como ramo", () => {
    expect(humanSegment({ segment: null, prospect_segment: null, cnae: "8230001" })).toBe("Ramo não informado");
  });
  it("usa segment quando existe", () => {
    expect(humanSegment({ segment: "Indústrias", prospect_segment: null, cnae: null })).toBe("Indústrias");
  });
  it("cai para prospect_segment quando segment está vazio", () => {
    expect(humanSegment({ segment: null, prospect_segment: "Agro", cnae: "0111301" })).toBe("Agro");
  });
});

describe("proximidade da feira", () => {
  const now = new Date("2027-06-01T00:00:00.000Z");
  it("feira já passada tem rótulo próprio — não vira 'sem feira ligada'", () => {
    expect(fairProximity("2027-05-01", now)).toBe("passada");
  });
  it("sem nenhuma feira, a proximidade é nula", () => {
    expect(fairProximity(null, now)).toBeNull();
  });
  it("feira em 10 dias cai em até 30 dias", () => {
    expect(fairProximity("2027-06-11", now)).toBe("ate_30");
  });
  it("feira em 60 dias cai em 31–90 dias", () => {
    expect(fairProximity("2027-07-31", now)).toBe("31_90");
  });
  it("feira em mais de 90 dias cai em mais_90", () => {
    expect(fairProximity("2027-12-01", now)).toBe("mais_90");
  });
});

describe("lead novo por janela", () => {
  const now = new Date("2027-06-10T00:00:00.000Z");
  it("dentro da janela de 7 dias", () => {
    expect(isNewWithin("2027-06-05T00:00:00.000Z", 7, now)).toBe(true);
  });
  it("fora da janela de 7 dias, mas dentro de 30", () => {
    expect(isNewWithin("2027-05-20T00:00:00.000Z", 7, now)).toBe(false);
    expect(isNewWithin("2027-05-20T00:00:00.000Z", 30, now)).toBe(true);
  });
});
