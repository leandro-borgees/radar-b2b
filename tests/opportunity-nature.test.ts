import { describe, expect, it } from "vitest";
import {
  classifyOpportunityNature, classifySignalNature, detectRecurrence, hasConfirmedPurchaseEvidence, hasRecurrenceEvidence, looksConcluded,
  type SignalForNature,
} from "@/modules/signals/opportunity-nature";

const base: SignalForNature = {
  kind: "convention", status: "new", factLevel: "confirmed", occursOn: "2099-01-01",
  dismissReason: null, evidence: "e", description: "d",
};

describe("classifySignalNature (seção 4, natureza independente do cluster ABC)", () => {
  it("ocasião futura confirmada é sempre imediata", () => {
    expect(classifySignalNature(base)).toBe("imediata");
  });

  it("demanda explícita (ad_lead/inbound) é sempre imediata, mesmo sem data", () => {
    expect(classifySignalNature({ ...base, kind: "ad_lead", occursOn: null, factLevel: "confirmed" })).toBe("imediata");
  });

  it("ocasião do tipo certo sem data/confirmação suficiente é antecipada, nunca imediata (seção 4.3)", () => {
    expect(classifySignalNature({ ...base, kind: "expansion", occursOn: null, factLevel: "hypothesis" })).toBe("antecipada");
    expect(classifySignalNature({ ...base, kind: "franchise", occursOn: null, factLevel: "forecast" })).toBe("antecipada");
  });

  it("fato concluído (status dismissed + evidência de conclusão) nunca é demanda imediata — vira monitoramento por padrão", () => {
    const concluded: SignalForNature = { ...base, status: "dismissed", factLevel: "confirmed",
      dismissReason: "Evento já realizado: post relata o lançamento como concluído.", evidence: "o lançamento já aconteceu" };
    expect(classifySignalNature(concluded)).toBe("monitoramento");
  });

  it("fato concluído mas com evidência própria de recorrência (ex.: 'nossa convenção anual') vira recorrente provável, nunca comprovado sozinho", () => {
    const concluded: SignalForNature = { ...base, status: "dismissed", factLevel: "confirmed",
      dismissReason: "Evento já realizado.", evidence: "nossa convenção anual já aconteceu este ano" };
    expect(classifySignalNature(concluded)).toBe("recorrente_provavel");
  });

  it("reconhece 'tradição desde 20xx' como evidência de recorrência (caso real: Grupo Lins Ferrão, homologação 03/01/2027)", () => {
    const concluded: SignalForNature = { ...base, status: "dismissed", factLevel: "confirmed",
      dismissReason: "O próprio post afirma que o fato já aconteceu.",
      description: "A empresa afirma cultivar essa tradição desde 2020." };
    expect(classifySignalNature(concluded)).toBe("recorrente_provavel");
  });

  it("uma compra passada isolada nunca promove a recorrente_comprovado sozinha, mesmo mencionando recorrência", () => {
    const concluded: SignalForNature = { ...base, status: "dismissed", factLevel: "confirmed",
      dismissReason: "Evento já realizado.", evidence: "fazemos isso todo ano" };
    const nature = classifySignalNature(concluded);
    expect(nature).not.toBe("recorrente_comprovado");
  });
});

describe("detectRecurrence (seção 6: exige quantidade de ocorrências independentes)", () => {
  it("uma única ocorrência nunca é 'comprovada', mesmo com linguagem de recorrência", () => {
    const group = { companyName: "X", signals: [{ ...base, evidence: "nossa convenção anual" }] };
    expect(detectRecurrence(group)).toBe("provavel");
  });

  it("duas ocorrências independentes (datas/descrições diferentes) comprovam recorrência", () => {
    const group = {
      companyName: "X",
      signals: [
        { ...base, occursOn: "2026-03-01", description: "Convenção de vendas 2026" },
        { ...base, occursOn: "2027-03-01", description: "Convenção de vendas 2027" },
      ],
    };
    expect(detectRecurrence(group)).toBe("comprovada");
  });

  it("sem nenhuma ocorrência repetida nem linguagem de recorrência, fica desconhecida", () => {
    const group = { companyName: "X", signals: [{ ...base, evidence: "e", description: "d" }] };
    expect(detectRecurrence(group)).toBe("desconhecida");
  });
});

describe("classifyOpportunityNature (combina sinal + grupo da empresa)", () => {
  it("promove a recorrente_comprovado só quando o grupo tem >=2 ocorrências independentes", () => {
    const concluded: SignalForNature = { ...base, status: "dismissed", factLevel: "confirmed",
      dismissReason: "Evento já realizado.", evidence: "convenção" };
    const group = {
      companyName: "X",
      signals: [
        { ...concluded, occursOn: "2026-03-01", description: "Convenção 2026" },
        { ...concluded, occursOn: "2027-03-01", description: "Convenção 2027" },
      ],
    };
    expect(classifyOpportunityNature(concluded, group)).toBe("recorrente_comprovado");
  });

  it("nunca rebaixa/promove uma oportunidade imediata ou antecipada com base no grupo", () => {
    const imediata = { ...base };
    expect(classifyOpportunityNature(imediata, { companyName: "X", signals: [imediata, imediata] })).toBe("imediata");
  });

  it("sem grupo informado, usa só a classificação individual", () => {
    const concluded: SignalForNature = { ...base, status: "dismissed", factLevel: "confirmed",
      dismissReason: "Evento já realizado.", evidence: "e" };
    expect(classifyOpportunityNature(concluded)).toBe("monitoramento");
  });
});

describe("hasConfirmedPurchaseEvidence (seção 11, 03/01/2027: evento concluído sem compra real não fica em monitoramento)", () => {
  it("não reconhece compra num evento concluído que não menciona brinde/kit/presente (casos reais: Honda Samurai, Mercedes-Benz/Divena)", () => {
    expect(hasConfirmedPurchaseEvidence("realização de um evento de lançamento de um novo modelo da Honda")).toBe(false);
    expect(hasConfirmedPurchaseEvidence("celebração de inauguração da nova loja e fábrica")).toBe(false);
  });
  it("reconhece compra real quando o texto cita brinde, kit, presente ou o verbo de distribuição (caso real: Grupo Lins Ferrão)", () => {
    expect(hasConfirmedPurchaseEvidence("a lancheira que presenteamos nossos colaboradores")).toBe(true);
    expect(hasConfirmedPurchaseEvidence("distribuímos kits para os participantes")).toBe(true);
  });
});

describe("hasRecurrenceEvidence/looksConcluded (palavras-chave, nunca presumidas do silêncio)", () => {
  it("não considera recorrência sem a palavra no texto", () => {
    expect(hasRecurrenceEvidence("realizamos o evento")).toBe(false);
  });
  it("reconhece conclusão só com a frase explícita", () => {
    expect(looksConcluded("vamos fazer em breve")).toBe(false);
    expect(looksConcluded("o evento já aconteceu")).toBe(true);
  });
});
