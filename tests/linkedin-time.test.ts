import { describe, expect, it } from "vitest";
import { resolveOccasionTemporal } from "@/modules/signals/linkedin-time";

const base = { postedOn: null as string | null, occursOnExact: null as string | null, relativeOffset: null,
  explicitlyConcluded: false, explicitlyPostponed: false };

describe("resolveOccasionTemporal (pedido do dono, 01/01/2027, correção de inteligência temporal)", () => {
  it("Exemplo 1: 'próxima semana' publicado 10/12/2026, analisado em 01/01/2027 — janela já passou, nunca 'future'", () => {
    const r = resolveOccasionTemporal({ ...base, postedOn: "2026-12-10", today: "2027-01-01",
      relativeOffset: { unit: "week", amount: 1 } });
    expect(r.status).toBe("needs_reconfirmation");
    expect(r.resolvedOccursOn).toBe("2026-12-17");
  });

  it("Exemplo 2: 'próximo mês' publicado 28/12/2026, analisado em 01/01/2027 — ocasião potencialmente futura (virada de ano)", () => {
    const r = resolveOccasionTemporal({ ...base, postedOn: "2026-12-28", today: "2027-01-01",
      relativeOffset: { unit: "month", amount: 1 } });
    expect(r.status).toBe("future");
    expect(r.resolvedOccursOn).toBe("2027-01-01");
    expect(r.precision).toBe("month");
  });

  it("Exemplo 3: sem data nem deslocamento relativo — pendente de confirmação, nunca inventa data", () => {
    const r = resolveOccasionTemporal({ ...base, postedOn: "2027-01-01", today: "2027-01-01" });
    expect(r.status).toBe("unknown");
    expect(r.resolvedOccursOn).toBeNull();
  });

  it("Exemplo 4: data exata futura citada (feira em março de 2027), post antigo — idade da publicação não importa", () => {
    const r = resolveOccasionTemporal({ ...base, postedOn: "2026-06-01", today: "2027-01-01", occursOnExact: "2027-03-01" });
    expect(r.status).toBe("future");
  });

  it("nunca confunde previsão passada com realização comprovada: data exata no passado sem confirmação vira needs_reconfirmation, não concluded", () => {
    const r = resolveOccasionTemporal({ ...base, postedOn: "2026-01-01", today: "2027-01-01", occursOnExact: "2026-06-15" });
    expect(r.status).toBe("needs_reconfirmation");
  });

  it("só marca concluded quando o próprio post afirma que o fato já aconteceu", () => {
    const r = resolveOccasionTemporal({ ...base, postedOn: "2026-12-01", today: "2027-01-01",
      occursOnExact: "2026-12-05", explicitlyConcluded: true });
    expect(r.status).toBe("concluded");
  });

  it("adiamento sem nova data fica pendente (postponed), sem inventar data", () => {
    const r = resolveOccasionTemporal({ ...base, postedOn: "2026-12-01", today: "2027-01-01", explicitlyPostponed: true });
    expect(r.status).toBe("postponed");
    expect(r.resolvedOccursOn).toBeNull();
  });

  it("adiamento com nova data exata informada usa a nova data normalmente (explicitlyPostponed não bloqueia data exata)", () => {
    const r = resolveOccasionTemporal({ ...base, postedOn: "2026-12-01", today: "2027-01-01",
      occursOnExact: "2027-02-01", explicitlyPostponed: true });
    expect(r.status).toBe("future");
    expect(r.resolvedOccursOn).toBe("2027-02-01");
  });

  it("virada de mês: 'amanhã' publicado no último dia do mês cai certo no 1º dia do mês seguinte", () => {
    const r = resolveOccasionTemporal({ ...base, postedOn: "2026-11-30", today: "2026-11-30",
      relativeOffset: { unit: "day", amount: 1 } });
    expect(r.resolvedOccursOn).toBe("2026-12-01");
    expect(r.status).toBe("future");
  });

  it("virada de ano: 'daqui a 15 dias' publicado em 20/12/2026 cai em 2027", () => {
    const r = resolveOccasionTemporal({ ...base, postedOn: "2026-12-20", today: "2026-12-20",
      relativeOffset: { unit: "day", amount: 15 } });
    expect(r.resolvedOccursOn).toBe("2027-01-04");
    expect(r.status).toBe("future");
  });

  it("dia que não existe no mês seguinte (31/01 + 1 mês) cai em fevereiro, nunca em março", () => {
    const r = resolveOccasionTemporal({ ...base, postedOn: "2027-01-31", today: "2027-01-31",
      relativeOffset: { unit: "month", amount: 1 } });
    // Precisão mensal sempre usa o 1º dia do período, então o caso principal já não rola o dia —
    // este teste cobre a soma de meses em si (addMonths), usada também para trimestre.
    expect(r.resolvedOccursOn).toBe("2027-02-01");
  });

  it("'próximo trimestre' soma 3 meses e respeita o fim do trimestre, não do mês isolado", () => {
    const r = resolveOccasionTemporal({ ...base, postedOn: "2026-11-15", today: "2027-01-15",
      relativeOffset: { unit: "quarter", amount: 1 } });
    // Publicado em novembro/2026 (4º tri), "próximo trimestre" = 1º tri de 2027 (jan-mar) = 2027-01-01.
    expect(r.resolvedOccursOn).toBe("2027-01-01");
    expect(r.status).toBe("future"); // hoje (15/01/2027) ainda dentro do trimestre previsto (até 31/03/2027)
  });

  it("'próximo trimestre' cujo fim já passou vira needs_reconfirmation", () => {
    const r = resolveOccasionTemporal({ ...base, postedOn: "2026-11-15", today: "2027-04-01",
      relativeOffset: { unit: "quarter", amount: 1 } });
    expect(r.status).toBe("needs_reconfirmation");
  });

  it("ocasião em andamento hoje (data exata = hoje) vira ongoing, não future nem needs_reconfirmation", () => {
    const r = resolveOccasionTemporal({ ...base, postedOn: "2026-12-01", today: "2027-01-01", occursOnExact: "2027-01-01" });
    expect(r.status).toBe("ongoing");
  });

  it("sem postedOn, só com deslocamento relativo, fica unknown (não há âncora para calcular)", () => {
    const r = resolveOccasionTemporal({ ...base, postedOn: null, today: "2027-01-01",
      relativeOffset: { unit: "week", amount: 1 } });
    expect(r.status).toBe("unknown");
  });
});
