import { describe, expect, it } from "vitest";
import { alternativeDateFilter, reformulations, stripQuotes } from "@/modules/signals/query-reformulation";

describe("reformulations (pedido do dono, 03/01/2027: reaproveitar termos vazios com variações determinísticas)", () => {
  it("sempre inclui a consulta original intacta, vinculada ao id do termo canônico", () => {
    const term = { id: "canonical:REC-042", template: '"planejamento da distribuição de kits para participantes"' };
    const out = reformulations(term);
    expect(out[0]).toEqual({ termId: "canonical:REC-042", label: "original", text: term.template });
  });

  it("gera a variante sem aspas", () => {
    const term = { id: "x", template: '"estamos preparando nosso estande"' };
    const out = reformulations(term);
    expect(out.find((r) => r.label === "sem_aspas")?.text).toBe("estamos preparando nosso estande");
  });

  it("remove o fraseado de abertura comum (planejamento da/de, preparativos, etc.) na variante reduzida", () => {
    const term = { id: "x", template: '"planejamento da distribuição de kits para participantes"' };
    const out = reformulations(term);
    expect(out.find((r) => r.label === "reduzida")?.text).toBe("distribuição de kits para participantes");
  });

  it("extrai as palavras-chave centrais (últimas palavras de conteúdo, sem stopword)", () => {
    const term = { id: "x", template: '"planejamento da distribuição de kits para participantes"' };
    const out = reformulations(term);
    expect(out.find((r) => r.label === "palavras_chave")?.text).toBe("distribuição kits participantes");
  });

  it("tira o prefixo site:linkedin.com/posts antes de reformular (não reformula o operador de busca)", () => {
    const term = { id: "x", template: 'site:linkedin.com/posts "presenteamos nossos colaboradores"' };
    const out = reformulations(term);
    expect(out.find((r) => r.label === "sem_aspas")?.text).toBe("presenteamos nossos colaboradores");
  });

  it("não duplica uma variante idêntica à anterior (termo já curto, sem fraseado de abertura)", () => {
    const term = { id: "x", template: '"vamos inaugurar"' };
    const out = reformulations(term);
    const texts = out.map((r) => r.text);
    expect(new Set(texts).size).toBe(texts.length);
  });

  it("stripQuotes remove só as aspas externas, preserva aspas internas", () => {
    expect(stripQuotes('"kits para o evento" "2027"')).toBe('kits para o evento" "2027');
  });
});

describe("alternativeDateFilter (pedido do dono: semana x mês conforme a natureza)", () => {
  it("recomenda janela mais ampla (mês) para compradores históricos/recorrentes", () => {
    expect(alternativeDateFilter("recurring")).toBe("mes");
  });
  it("recomenda semana para demanda explícita e sinal futuro (urgência)", () => {
    expect(alternativeDateFilter("explicit")).toBe("semana");
    expect(alternativeDateFilter("signal")).toBe("semana");
  });
});
