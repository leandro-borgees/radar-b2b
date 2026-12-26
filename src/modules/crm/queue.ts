/** Ordem e filtros da fila de contato e da central comercial. Funções puras. */
import { inboundSince, slaDueAt, slaState, type Calendar, type SlaState } from "@/modules/scoring/sla";

export type QueueContact = { id: string; name?: string | null; status?: string | null; department?: string | null; email: string | null; phone: string | null; whatsapp_permission: string };
export type QueueRow = {
  id: string; company_id: string | null; owner_id: string | null; next_action_at: string | null;
  companies: { name: string; city: string | null; state: string | null; domain: string | null; contacts: QueueContact[] } | null;
  events: { id: string; name: string; starts_on: string | null; approach_text: string | null } | null;
  /** Contato da própria oportunidade (leads sem empresa). */
  contacts?: QueueContact | null;
  title?: string; score?: number | null; score_class?: string | null; manual_priority?: number | null;
  signal?: string; signal_reason?: string | null; dedupe_key?: string | null; first_origin?: { channel?: string } | null;
  inbound_at?: string | null; first_response_at?: string | null; created_at?: string;
  score_detail?: { blocks?: string[] } | null;
};
export type Filter = { contact: "com" | "sem" | "todos"; owner: "todas" | "minhas" | "sem" };

export const rowName = (r: QueueRow) => r.companies?.name ?? r.contacts?.name ?? r.title ?? "Sem nome";
export const rowContacts = (r: QueueRow): QueueContact[] =>
  [...new Map([...(r.contacts ? [r.contacts] : []), ...(r.companies?.contacts ?? [])].map((c) => [c.id, c])).values()];

/** Contato utilizável: descadastrado não conta. */
export const reachable = (r: QueueRow) =>
  rowContacts(r).find((c) => c.whatsapp_permission !== "opted_out" && (c.phone || c.email)) ?? null;

/** Inbound ainda sem resposta. O SLA vale mesmo com score incompleto. */
export const awaitingReply = (r: QueueRow) =>
  !!r.signal && !r.first_response_at
  && !!inboundSince({ ...r, signal: r.signal, created_at: r.created_at ?? "" });

/**
 * Bloqueadas saem. Depois: retorno vencido; inbound sem resposta; prioridade manual; score;
 * quem tem telefone e e-mail; a feira mais próxima. Retorno futuro sai da fila até a data.
 */
export function buildQueue(rows: QueueRow[], f: Filter, userId: string, now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  const due = (r: QueueRow) => (r.next_action_at ? Date.parse(r.next_action_at) <= now.getTime() : false);
  const reach = (r: QueueRow) => { const c = reachable(r); return c ? (c.phone ? 2 : 0) + (c.email ? 1 : 0) : 0; };
  // Feira já passada ou sem data vai para o fim.
  const day = (r: QueueRow) => (r.events?.starts_on && r.events.starts_on >= today ? r.events.starts_on : "9999");
  return rows
    .filter((r) => !r.score_detail?.blocks?.length)
    .filter((r) => !r.next_action_at || due(r))
    .filter((r) => f.contact === "todos" || (f.contact === "com") === !!reachable(r))
    .filter((r) => f.owner === "todas" || (f.owner === "minhas" ? r.owner_id === userId : !r.owner_id))
    .sort((a, b) => Number(due(b)) - Number(due(a)) || Number(awaitingReply(b)) - Number(awaitingReply(a))
      || (a.manual_priority ?? 9) - (b.manual_priority ?? 9) || (b.score ?? -1) - (a.score ?? -1)
      || reach(b) - reach(a) || day(a).localeCompare(day(b)) || rowName(a).localeCompare(rowName(b), "pt-BR"));
}

// ---------- Central comercial ----------

export const SECTIONS = {
  inbound: "Novos inbound", atrasos: "Atrasos", retornos: "Retornos", propostas: "Propostas",
  reativacao: "Reativação", prospeccao: "Prospecção", sinais: "Sinais", parceiros: "Parceiros",
} as const;
export type Section = keyof typeof SECTIONS;
export const ALERTS = {
  sem_acao: "Sem próxima ação", duplicada: "Possível duplicada", estagnada: "Estagnada",
  prazo: "Prazo inviável", score_velho: "Score desatualizado", bloqueada: "Bloqueada",
} as const;
export type Alert = keyof typeof ALERTS;
export const STAGNANT_DAYS = 14;
const SCORE_DAYS = 7;
const DAY = 86_400_000;

export type CentralOpp = {
  id: string; title: string; company_id: string | null; contact_id: string | null; event_id: string | null;
  owner_id: string | null; stage_name: string; signal: string; signal_reason: string; dedupe_key: string | null;
  first_origin: { channel?: string } | null; created_at: string; inbound_at: string | null; first_response_at: string | null;
  next_action: string | null; next_action_at: string | null; desired_delivery: string | null; approach_by: string | null;
  manual_priority: number | null; priority_reason: string | null; score: number | null; score_class: string | null;
  score_coverage: number | null; scored_at: string | null; score_detail: { blocks?: string[] } | null;
  companyName: string | null; contactName: string | null; lastActivityAt: string | null;
  /** Tarefa aberta mais próxima. */
  taskDueAt: string | null; hasProposal: boolean;
};
/** Itens que ainda não são oportunidade (sinal, parceiro, ação de pós-venda). */
export type Loose = {
  id: string; section: "sinais" | "parceiros" | "reativacao"; title: string; detail: string; href: string;
  ownerId: string | null; dueAt: string | null;
};
export type Item = {
  key: string; section: Section; sections: Section[]; title: string; ownerId: string | null; dueAt: string | null;
  alerts: Alert[]; sla: { state: SlaState; dueAt: string } | null; opp: CentralOpp | null; loose: Loose | null;
};

/** Mesma empresa (ou mesmo contato, sem empresa) e mesmo evento em andamento. */
export function duplicates(rows: { id: string; company_id: string | null; contact_id: string | null; event_id: string | null }[]) {
  const groups = new Map<string, string[]>();
  for (const r of rows) {
    const who = r.company_id ?? r.contact_id;
    if (!who) continue;
    const key = `${who}|${r.event_id ?? ""}`;
    groups.set(key, [...(groups.get(key) ?? []), r.id]);
  }
  return new Set([...groups.values()].filter((g) => g.length > 1).flat());
}

export function oppItem(o: CentralOpp, x: { now: Date; timeZone: string; dup: Set<string>; leadDays: number; calendar?: Calendar }): Item {
  const now = x.now.getTime();
  const since = inboundSince(o);
  const sla = since ? { state: slaState(since, o.first_response_at, x.timeZone, x.now, x.calendar), dueAt: slaDueAt(since, x.timeZone, x.calendar) } : null;
  const dueAt = [o.next_action_at, o.taskDueAt, sla && !o.first_response_at ? sla.dueAt : null]
    .filter((d): d is string => !!d).sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;
  const late = !!dueAt && Date.parse(dueAt) < now;
  const sections: Section[] = [];
  if (since && !o.first_response_at) sections.push("inbound");
  if (late) sections.push("atrasos");
  if (o.next_action_at || o.taskDueAt) sections.push("retornos");
  if (o.hasProposal) sections.push("propostas");
  if (/^requote:/.test(o.dedupe_key ?? "") || o.first_origin?.channel === "repurchase") sections.push("reativacao");
  if (!sections.length) sections.push("prospeccao");

  const alerts: Alert[] = [];
  if (o.score_detail?.blocks?.length) alerts.push("bloqueada");
  if (!o.next_action && !o.next_action_at && !o.taskDueAt) alerts.push("sem_acao");
  if (x.dup.has(o.id)) alerts.push("duplicada");
  if (now - Date.parse(o.lastActivityAt ?? o.created_at) > STAGNANT_DAYS * DAY) alerts.push("estagnada");
  if (o.desired_delivery && (Date.parse(o.desired_delivery) - now) / DAY < x.leadDays) alerts.push("prazo");
  if (!o.scored_at || now - Date.parse(o.scored_at) > SCORE_DAYS * DAY
    || (!!o.lastActivityAt && Date.parse(o.lastActivityAt) > Date.parse(o.scored_at) + 60_000)) alerts.push("score_velho");

  return {
    key: o.id, section: sections[0], sections, title: o.companyName ?? o.contactName ?? o.title,
    ownerId: o.owner_id, dueAt, alerts, sla, opp: o, loose: null,
  };
}

export const looseItem = (l: Loose, now: Date): Item => ({
  key: `${l.section}:${l.id}`, section: l.section,
  sections: l.dueAt && Date.parse(l.dueAt) < now.getTime() ? [l.section, "atrasos"] : [l.section],
  title: l.title, ownerId: l.ownerId, dueAt: l.dueAt, alerts: [], sla: null, opp: null, loose: l,
});

/** Bloqueadas no fim; inbound sem resposta, atrasos, prioridade manual, score e prazo. */
export function sortItems(items: Item[]) {
  const rank = (i: Item) => (i.alerts.includes("bloqueada") ? 3 : i.sections.includes("inbound") ? 0
    : i.sections.includes("atrasos") ? 1 : 2);
  const time = (i: Item) => (i.dueAt ? Date.parse(i.dueAt) : Number.MAX_SAFE_INTEGER);
  return [...items].sort((a, b) => rank(a) - rank(b)
    || (a.opp?.manual_priority ?? 9) - (b.opp?.manual_priority ?? 9)
    || (b.opp?.score ?? -1) - (a.opp?.score ?? -1)
    || time(a) - time(b) || a.title.localeCompare(b.title, "pt-BR"));
}

export type CentralFilter = { q?: string; section?: string; alert?: string; scoreClass?: string; owner?: string; event?: string };
export function filterItems(items: Item[], f: CentralFilter, userId: string) {
  const q = f.q?.trim().toLocaleLowerCase("pt-BR");
  return items.filter((i) =>
    (!q || `${i.title} ${i.opp?.title ?? i.loose?.detail ?? ""}`.toLocaleLowerCase("pt-BR").includes(q))
    && (!f.section || i.sections.includes(f.section as Section))
    && (!f.alert || i.alerts.includes(f.alert as Alert))
    && (!f.scoreClass || i.opp?.score_class === f.scoreClass)
    && (!f.owner || (f.owner === "eu" ? i.ownerId === userId : !i.ownerId))
    && (f.event !== "sem" || (!!i.opp && !i.opp.event_id)));
}
