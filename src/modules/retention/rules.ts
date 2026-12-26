/** Regras puras de retenção (sem banco). Toda sugestão informa a base; sem base, não há sugestão. */
import { fold } from "@/modules/radar/match";
import { addDays } from "@/modules/reactivation/queue";

export type Kind = "satisfaction" | "review_referral" | "repurchase" | "recovery" | "occasion";
export const KIND_LABEL: Record<Kind, string> = {
  satisfaction: "Satisfação", review_referral: "Avaliação e indicação", repurchase: "Recompra",
  recovery: "Recuperação de proposta", occasion: "Ocasião",
};
export type Status = "open" | "done" | "dismissed" | "blocked";
export const STATUS_LABEL: Record<Status, string> = { open: "Abertas", blocked: "Bloqueadas", done: "Concluídas", dismissed: "Descartadas" };
export const SATISFACTION = ["Satisfeito", "Insatisfeito", "Sem resposta"] as const;

export type Suggestion = { kind: Kind; companyId: string | null; opportunityId: string | null; dueOn: string;
  title: string; message: string | null; basis: string; dedupeKey: string };

export type Reminders = { satisfactionDays: number; reviewDays: number };
export function reminders(rules: Record<string, unknown> | null | undefined): Reminders {
  const r = (rules?.retention ?? {}) as Partial<Record<keyof Reminders, unknown>>;
  const day = (v: unknown, fallback: number) => (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 180 ? (v as number) : fallback);
  return { satisfactionDays: day(r.satisfactionDays, 3), reviewDays: day(r.reviewDays, 15) };
}

export type Delivery = { orderId: string; companyId: string | null; opportunityId: string | null; deliveredOn: string;
  item: string; reworked: boolean; satisfaction: string | null };
/** Pós-venda das entregas recentes. Avaliação e indicação só sem retrabalho e sem insatisfação registrada. */
export function postSale(list: Delivery[], r: Reminders, today: string): Suggestion[] {
  return list.filter((d) => d.deliveredOn >= addDays(today, -60)).flatMap((d) => {
    const base = { companyId: d.companyId, opportunityId: d.opportunityId, basis: `Pedido de ${d.item} entregue em ${br(d.deliveredOn)}` };
    const out: Suggestion[] = [{ ...base, kind: "satisfaction", dueOn: addDays(d.deliveredOn, r.satisfactionDays),
      title: `Confirmar satisfação: ${d.item}`, dedupeKey: `satisfaction:${d.orderId}`,
      message: "Olá! Seu pedido foi entregue. Chegou tudo certo e como você esperava?" }];
    if (!d.reworked && d.satisfaction !== "Insatisfeito") out.push({ ...base, kind: "review_referral",
      dueOn: addDays(d.deliveredOn, r.reviewDays), title: `Pedir avaliação e indicação: ${d.item}`,
      dedupeKey: `review:${d.orderId}`,
      message: "Olá! Se o resultado agradou, pode deixar uma avaliação ou indicar alguém que precise de brindes?" });
    return out;
  });
}

export type Purchase = { companyId: string; on: string; item: string; amountCents: number | null;
  marginCents: number | null; quantity: number | null; eventName: string | null; artReference: string | null };

/** Venda já entregue pelo Radar (uma versão de orçamento, somando seus pedidos). */
export type Sale = { companyId: string; items: string[]; quantity: number | null; amountCents: number | null;
  orderedOn: string; deliveredOn: string };

/**
 * O mesmo pedido pode estar na planilha importada e nas entregas do Radar.
 * `same`: certeza (empresa, item, quantidade e valor iguais, data dentro do pedido, par único): conta só a do Radar.
 * `doubts`: parecido, mas sem certeza: as duas continuam contando e uma pessoa confere.
 * Os números são posições em `past` e `sales`.
 */
export function matchImported(past: Purchase[], sales: Sale[]) {
  const norm = (v: string) => fold(v).replace(/\s+/g, " ").trim();
  const near = (p: Purchase, s: Sale, slack: number) =>
    p.companyId === s.companyId && p.on >= addDays(s.orderedOn, -slack) && p.on <= addDays(s.deliveredOn, slack);
  const sameItem = (p: Purchase, s: Sale) => s.items.some((i) => norm(i) === norm(p.item));
  const equal = (a: number | null, b: number | null) => a !== null && b !== null && a === b;
  const exact = past.flatMap((p, i) => sales.flatMap((s, j) =>
    near(p, s, 7) && sameItem(p, s) && equal(p.quantity, s.quantity) && equal(p.amountCents, s.amountCents) ? [{ past: i, sale: j }] : []));
  const same = exact.filter((m) => exact.filter((o) => o.past === m.past || o.sale === m.sale).length === 1);
  const doubts = past.flatMap((p, i) => sales.flatMap((s, j) =>
    !same.some((m) => m.past === i || m.sale === j) && near(p, s, 30)
      && (sameItem(p, s) || equal(p.amountCents, s.amountCents) || equal(p.quantity, s.quantity)) ? [{ past: i, sale: j }] : []));
  return { same, doubts };
}

const byCompany = (list: Purchase[]) => {
  const map = new Map<string, Purchase[]>();
  for (const p of list) (map.get(p.companyId) ?? map.set(p.companyId, []).get(p.companyId)!).push(p);
  for (const l of map.values()) l.sort((a, b) => a.on.localeCompare(b.on));
  return map;
};
const DAY = 86400000;
/** Mediana dos intervalos entre datas de compra distintas; null sem duas compras separadas por 30 dias ou mais. */
export function interval(dates: string[]): number | null {
  const days = [...new Set(dates)].sort();
  const gaps = days.slice(1).map((d, i) => (Date.parse(d) - Date.parse(days[i])) / DAY).filter((g) => g >= 30).sort((a, b) => a - b);
  if (!gaps.length) return null;
  const m = Math.floor(gaps.length / 2);
  return Math.round(gaps.length % 2 ? gaps[m] : (gaps[m - 1] + gaps[m]) / 2);
}

export function repurchases(purchases: Purchase[], today: string): Suggestion[] {
  const out: Suggestion[] = [];
  for (const [companyId, list] of byCompany(purchases)) {
    const last = list[list.length - 1];
    const gap = interval(list.map((p) => p.on));
    const art = last.artReference ? `; arte ${last.artReference} pode ser reaproveitada` : "";
    const qty = last.quantity ? `${last.quantity} un. de ` : "";
    // Previsão vencida há mais de um ano não vira tarefa: fica na fila de reativação.
    if (gap && addDays(last.on, gap) >= addDays(today, -365)) out.push({
      kind: "repurchase", companyId, opportunityId: null, dueOn: addDays(last.on, Math.max(0, gap - 30)),
      title: `Recompra estimada: ${last.item}`, dedupeKey: `repurchase:${companyId}:${last.on}`,
      basis: `${list.length} compras, intervalo mediano de ${gap} dias; último pedido: ${qty}${last.item} em ${br(last.on)}${art} (estimativa)`,
      message: `Olá! Está chegando a época em que você costuma repor ${last.item}. Posso preparar uma cotação?` });
    const events = new Map(list.filter((p) => p.eventName).map((p) => [fold(p.eventName!), p]));
    for (const [key, p] of events) {
      const next = addDays(p.on, 365);
      if (next < today) continue;
      out.push({ kind: "occasion", companyId, opportunityId: null, dueOn: addDays(next, -45),
        title: `Ocasião: ${p.eventName}`, dedupeKey: `occasion:${companyId}:${key}:${next.slice(0, 4)}`,
        basis: `Comprou ${p.item} para ${p.eventName} em ${br(p.on)}; a próxima edição não está confirmada`,
        message: `Olá! Vocês vão participar de ${p.eventName} novamente? Posso ajudar com os materiais.` });
    }
  }
  return out;
}

export type Lost = { opportunityId: string; companyId: string | null; title: string; reason: string; lostOn: string;
  desiredDelivery: string | null; newSignal: { id: string; description: string } | null };

/** O que fazer com cada motivo de perda. A ordem importa: vale a primeira que casar. */
export const RECOVERY = {
  protected: { match: /protegida/, how: "Não abordar (carteira protegida)" },
  silent: { match: /sem retorno|sem resposta|sem interesse/, how: "Só voltar com sinal novo" },
  budget: { match: /orcamento|verba/, how: "Retorno sobre orçamento em 90 dias, se autorizado" },
  price: { match: /preco|caro|valor/, how: "Alternativa viável em 7 dias" },
  timing: { match: /prazo|cancelado|adiado/, how: "Próxima edição ou nova data" },
  competitor: { match: /outro fornecedor|fornecedor atual|concorrente/, how: "Complemento em 60 dias" },
  unavailable: { match: /indisponi|estoque|fora do nosso escopo/, how: "Alternativa de produto em 14 dias" },
} as const;
export type RecoveryKey = keyof typeof RECOVERY | "other";
export const recoveryKey = (reason: string): RecoveryKey =>
  (Object.keys(RECOVERY) as (keyof typeof RECOVERY)[]).find((k) => RECOVERY[k].match.test(fold(reason))) ?? "other";

/** Recuperação por motivo de perda. Devolve null quando o certo é não voltar a abordar (ou uma pessoa decidir). */
export function recovery(l: Lost): Suggestion | null {
  const make = (dueOn: string, how: string, message: string, extra = ""): Suggestion => ({
    kind: "recovery", companyId: l.companyId, opportunityId: l.opportunityId, dueOn, message,
    title: `${how}: ${l.title}`.slice(0, 200), dedupeKey: `recovery:${l.opportunityId}${extra}`,
    basis: `Perdida em ${br(l.lostOn)} por "${l.reason}"` });
  switch (recoveryKey(l.reason)) {
    case "silent":
      return l.newSignal ? make(l.lostOn, "Reavaliar por sinal novo", `Novo sinal: ${l.newSignal.description}. Avalie antes de abordar.`, `:${l.newSignal.id}`) : null;
    case "budget":
      return make(addDays(l.lostOn, 90), "Retorno sobre orçamento", "Somente se o cliente autorizou o retorno: o orçamento para isso já foi liberado?");
    case "price":
      return make(addDays(l.lostOn, 7), "Oferecer alternativa viável", "Olá! Montei uma alternativa que pode caber melhor no seu orçamento. Posso enviar?");
    case "timing":
      return make(l.desiredDelivery ? addDays(l.desiredDelivery, 320) : addDays(l.lostOn, 90), "Retomar na próxima edição",
        "Olá! Quer planejar com antecedência a próxima edição?");
    case "competitor":
      return make(addDays(l.lostOn, 60), "Oferecer complemento", "Olá! Podemos complementar o que você já tem com outro item. Faz sentido?");
    case "unavailable":
      return make(addDays(l.lostOn, 14), "Oferecer alternativa de produto", "Olá! Temos uma opção alternativa para o que você precisava. Posso mostrar?");
    default:
      return null;
  }
}

/** Revisão das perdidas: quantas por motivo, qual o caminho e quais pedem decisão de uma pessoa. */
export function lossReview(lost: Lost[]) {
  const groups = new Map<string, { reason: string; how: string; count: number; withSignal: number; manual: boolean }>();
  for (const l of lost) {
    const key = recoveryKey(l.reason);
    const g = groups.get(l.reason) ?? groups.set(l.reason, {
      reason: l.reason, how: key === "other" ? "Revisar: motivo sem caminho definido" : RECOVERY[key].how, count: 0, withSignal: 0, manual: key === "other",
    }).get(l.reason)!;
    g.count++;
    if (l.newSignal) g.withSignal++;
  }
  return [...groups.values()].sort((a, b) => b.count - a.count);
}

export type Segment = "recurring" | "at_risk" | "new" | "single" | "inactive";
export const SEGMENT_LABEL: Record<Segment, string> = {
  recurring: "Recorrente ativo", at_risk: "Recorrente parado", new: "Cliente novo", single: "Compra única", inactive: "Inativo",
};
export type Rfm = { companyId: string; recencyDays: number; frequency: number; valueCents: number | null;
  marginCents: number | null; missingValue: number; missingMargin: number; segment: Segment };
/** RFM por regras fixas (a base é pequena demais para quintis). Valor e margem só do que foi registrado. */
export function rfm(purchases: Purchase[], today: string): Rfm[] {
  return [...byCompany(purchases)].map(([companyId, list]) => {
    const recencyDays = Math.round((Date.parse(today) - Date.parse(list[list.length - 1].on)) / DAY);
    const frequency = new Set(list.map((p) => p.on)).size;
    const sum = (k: "amountCents" | "marginCents") => {
      const known = list.filter((p) => p[k] !== null);
      return { total: known.length ? known.reduce((t, p) => t + p[k]!, 0) : null, missing: list.length - known.length };
    };
    const value = sum("amountCents"), margin = sum("marginCents");
    const segment: Segment = frequency > 1 ? (recencyDays <= 365 ? "recurring" : "at_risk")
      : recencyDays <= 180 ? "new" : recencyDays <= 365 ? "single" : "inactive";
    return { companyId, recencyDays, frequency, valueCents: value.total, marginCents: margin.total,
      missingValue: value.missing, missingMargin: margin.missing, segment };
  }).sort((a, b) => (b.valueCents ?? 0) - (a.valueCents ?? 0));
}

/** Receita de compras repetidas (a partir da 2ª data de cada empresa) dentro do período. */
export function recurringRevenue(purchases: Purchase[], from: string, to: string) {
  let totalCents = 0, repeatCents = 0, missing = 0;
  for (const list of byCompany(purchases).values()) {
    for (const p of list) {
      if (p.on < from || p.on > to) continue;
      if (p.amountCents === null) { missing++; continue; }
      totalCents += p.amountCents;
      if (p.on > list[0].on) repeatCents += p.amountCents;
    }
  }
  return { totalCents, repeatCents, missing };
}

/** Meses com demanda repetida. null sem pelo menos 12 meses de histórico. */
export function seasonality(purchases: Purchase[], minimum = 3) {
  if (!purchases.length) return null;
  const dates = purchases.map((p) => p.on).sort();
  if ((Date.parse(dates[dates.length - 1]) - Date.parse(dates[0])) / DAY < 365) return null;
  return Array.from({ length: 12 }, (_, i) => {
    const hits = purchases.filter((p) => Number(p.on.slice(5, 7)) === i + 1);
    return { month: i + 1, purchases: hits.length, years: new Set(hits.map((p) => p.on.slice(0, 4))).size };
  }).filter((m) => m.purchases >= minimum);
}

const br = (day: string) => day.split("-").reverse().join("/");
