/**
 * Inteligência temporal do LinkedIn (pedido do dono, 01/01/2027, correção pós-homologação):
 * cálculo de data determinístico em código, nunca delegado à IA — a IA só extrai dados estruturados
 * (unidade/quantidade do deslocamento relativo, se o fato já foi concluído, se foi adiado); quem
 * soma dias/meses/trimestres e compara com hoje é este módulo, puro e 100% testável sem IA.
 *
 * Datas de referência distintas, nunca confundidas:
 * - postedOn: data original da publicação (quando conhecida) — âncora das expressões relativas.
 * - today: data da análise, já resolvida pelo chamador no fuso America/Sao_Paulo (mesma convenção
 *   de `@/lib/format`'s `today()`, usada em todo o resto do projeto) — nunca calculada aqui.
 * - occursOnExact / resolvedOccursOn: data (ou 1º dia do período) da ocasião em si.
 * A data de descoberta do sinal é a própria `today` de quando o ingest roda; o prazo de compra/cotação,
 * quando informado no texto, já cai em `occursOn`/`description` via o esquema existente — não há um
 * terceiro prazo a modelar aqui além da ocasião.
 */

export const OFFSET_UNITS = ["day", "week", "month", "quarter"] as const;
export type OffsetUnit = (typeof OFFSET_UNITS)[number];
export type RelativeOffset = { unit: OffsetUnit; amount: number };

export const OCCASION_STATUSES = ["future", "ongoing", "needs_reconfirmation", "concluded", "postponed", "unknown"] as const;
export type OccasionStatus = (typeof OCCASION_STATUSES)[number];

export type TemporalInput = {
  postedOn: string | null;
  today: string;
  occursOnExact: string | null;
  relativeOffset: RelativeOffset | null;
  explicitlyConcluded: boolean;
  explicitlyPostponed: boolean;
};

export type TemporalResult = {
  status: OccasionStatus;
  resolvedOccursOn: string | null;
  precision: "day" | "week" | "month" | "quarter" | null;
  note: string;
};

function parts(dateStr: string): [number, number, number] {
  const [y, m, d] = dateStr.split("-").map(Number);
  return [y, m, d];
}
const toIso = (y: number, m0: number, d: number) => {
  const dt = new Date(Date.UTC(y, m0, d));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
};

/** Soma dias/semanas em calendário absoluto (sem fuso: só aritmética de data, AAAA-MM-DD -> AAAA-MM-DD). */
function addDays(dateStr: string, days: number): string {
  const [y, m, d] = parts(dateStr);
  return toIso(y, m - 1, d + days);
}

/**
 * Soma meses/trimestres tratando corretamente virada de ano (dezembro + 1 mês = janeiro do ano
 * seguinte) e dia que não existe no mês de destino (31/01 + 1 mês não vira 03/03, fica 28 ou 29/02).
 */
function addMonths(dateStr: string, months: number): string {
  const [y, m, d] = parts(dateStr);
  const total = (m - 1) + months;
  const newYear = y + Math.floor(total / 12);
  const newMonth0 = ((total % 12) + 12) % 12;
  const daysInNewMonth = new Date(Date.UTC(newYear, newMonth0 + 1, 0)).getUTCDate();
  return toIso(newYear, newMonth0, Math.min(d, daysInNewMonth));
}

/** 1º dia do mês em que a data cai. */
function firstOfMonth(dateStr: string): string {
  const [y, m] = parts(dateStr);
  return toIso(y, m - 1, 1);
}

/** Último dia do período (mês ou trimestre) que começa em `occursOn` (1º dia do período). */
function periodEnd(occursOn: string, precision: "month" | "quarter"): string {
  return addDays(addMonths(occursOn, precision === "month" ? 1 : 3), -1);
}

/**
 * Resolve um deslocamento relativo ("próxima semana", "no próximo mês", "daqui a 15 dias", "no
 * próximo trimestre") a partir da data de publicação, nunca de hoje — pedido explícito do dono: uma
 * publicação antiga ("amanhã" dito há 3 meses) não deve ser recalculada a partir de hoje.
 */
function resolveRelative(postedOn: string, offset: RelativeOffset): { occursOn: string; precision: "day" | "week" | "month" | "quarter" } {
  if (offset.unit === "day") return { occursOn: addDays(postedOn, offset.amount), precision: "day" };
  if (offset.unit === "week") return { occursOn: addDays(postedOn, offset.amount * 7), precision: "week" };
  if (offset.unit === "month") return { occursOn: firstOfMonth(addMonths(postedOn, offset.amount)), precision: "month" };
  // Trimestre é alinhado ao calendário (jan-mar, abr-jun, jul-set, out-dez), não "+3 meses literais"
  // a partir do dia da publicação: "próximo trimestre" publicado em novembro (4º tri) é jan-mar do
  // ano seguinte, nunca fev-abr.
  const [y, m] = parts(postedOn);
  const quarterStart0 = Math.floor((m - 1) / 3) * 3; // mês (0-indexado) do início do trimestre atual
  const total = quarterStart0 + offset.amount * 3;
  const newYear = y + Math.floor(total / 12);
  const newMonth0 = ((total % 12) + 12) % 12;
  return { occursOn: toIso(newYear, newMonth0, 1), precision: "quarter" };
}

/**
 * Classifica o andamento da ocasião comparando com `today`, nunca presumindo realização comprovada
 * só porque a janela prevista já passou (pedido do dono, 01/01/2027): janela passada sem confirmação
 * explícita vira "needs_reconfirmation", nunca "concluded" — só o próprio texto confirmando o fato
 * já ocorrido gera "concluded".
 */
export function resolveOccasionTemporal(input: TemporalInput): TemporalResult {
  const { postedOn, today, occursOnExact, relativeOffset, explicitlyConcluded, explicitlyPostponed } = input;

  if (explicitlyConcluded) {
    return { status: "concluded", resolvedOccursOn: occursOnExact ?? null, precision: occursOnExact ? "day" : null,
      note: "O próprio post afirma que o fato já aconteceu: sem demanda em aberto presumida." };
  }

  if (occursOnExact) {
    if (occursOnExact === today) return { status: "ongoing", resolvedOccursOn: occursOnExact, precision: "day",
      note: "Data exata informada, coincide com a data da análise." };
    if (occursOnExact > today) return { status: "future", resolvedOccursOn: occursOnExact, precision: "day",
      note: "Data exata informada, ainda no futuro em relação à análise." };
    return { status: "needs_reconfirmation", resolvedOccursOn: occursOnExact, precision: "day",
      note: "Data exata já passou sem confirmação explícita de realização: reconfirmar antes de presumir demanda aberta ou encerrada." };
  }

  if (explicitlyPostponed) {
    return { status: "postponed", resolvedOccursOn: null, precision: null,
      note: "O post relata adiamento/remarcação sem nova data: mantido pendente de confirmação, sem inventar data." };
  }

  if (relativeOffset && postedOn) {
    const { occursOn, precision } = resolveRelative(postedOn, relativeOffset);
    if (precision === "day" || precision === "week") {
      const status: OccasionStatus = occursOn > today ? "future" : occursOn === today ? "ongoing" : "needs_reconfirmation";
      const note = status === "future" ? `Calculado a partir da publicação (${postedOn}) + ${relativeOffset.amount} ${relativeOffset.unit}(s): ainda no futuro.`
        : status === "ongoing" ? `Calculado a partir da publicação (${postedOn}): coincide com a data da análise.`
          : `Calculado a partir da publicação (${postedOn}): a janela prevista já passou sem confirmação de realização — reconfirmar.`;
      return { status, resolvedOccursOn: occursOn, precision, note };
    }
    const end = periodEnd(occursOn, precision);
    const status: OccasionStatus = today <= end ? "future" : "needs_reconfirmation";
    const note = status === "future"
      ? `Calculado a partir da publicação (${postedOn}): ocasião potencialmente futura, respeitando a precisão de ${precision === "month" ? "mês" : "trimestre"} (dia não divulgado).`
      : `Calculado a partir da publicação (${postedOn}): o período de ${precision === "month" ? "mês" : "trimestre"} previsto já passou sem confirmação de realização — reconfirmar.`;
    return { status, resolvedOccursOn: occursOn, precision, note };
  }

  return { status: "unknown", resolvedOccursOn: null, precision: null,
    note: "Sem data exata nem deslocamento relativo suficiente: mantido como oportunidade pendente de confirmação, sem inventar data." };
}
