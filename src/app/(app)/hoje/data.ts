/** Carrega a central comercial. Consultas separadas (sem relacionamento embutido), todas as origens. */
import { stageByKey } from "@/modules/crm/stages";
import type { SupabaseClient } from "@supabase/supabase-js";
import { today } from "@/lib/format";
import { firstResponses } from "@/modules/cadence/context";
import { looseItem, duplicates, oppItem, sortItems, type CentralOpp, type Item, type Loose } from "@/modules/crm/queue";
import { leadDays } from "@/modules/radar/deadline";
import { chunks, fetchAll } from "@/modules/reports/fetch";
import { median } from "@/modules/reports/metrics";
import { loadEmailSettings } from "@/modules/cadence/settings";
import { inboundSince } from "@/modules/scoring/sla";

type Workspace = { id: string; timezone: string; commercial_rules: Record<string, unknown> };
type Raw = Omit<CentralOpp, "stage_name" | "companyName" | "contactName" | "lastActivityAt" | "taskDueAt" | "hasProposal">
  & { stage_id: string };

function reader(db: SupabaseClient, ws: string) {
  const all = <T>(table: string, cols: string, apply: (q: Query) => Query = (q) => q) =>
    fetchAll<T>((a, b) => apply(db.from(table).select(cols).eq("workspace_id", ws) as unknown as Query).order("id").range(a, b));
  const inIds = async <T>(table: string, cols: string, column: string, ids: string[], apply: (q: Query) => Query = (q) => q) => {
    const out: T[] = [];
    for (const part of chunks([...new Set(ids)])) out.push(...await all<T>(table, cols, (q) => apply(q.in(column, part))));
    return out;
  };
  return { all, inIds };
}
type Query = ReturnType<ReturnType<SupabaseClient["from"]>["select"]>;

export async function loadCentral(db: SupabaseClient, workspace: Workspace, now = new Date()): Promise<Item[]> {
  const { all, inIds } = reader(db, workspace.id);
  const stages = await all<{ id: string; name: string; kind: string; key?: string | null }>("funnel_stages", "*");
  const open = stages.filter((s) => s.kind === "open");
  const rows = await inIds<Raw>("opportunities",
    "id,title,company_id,contact_id,event_id,owner_id,stage_id,signal,signal_reason,dedupe_key,first_origin,created_at,inbound_at,first_response_at,next_action,next_action_at,desired_delivery,approach_by,manual_priority,priority_reason,score,score_class,score_coverage,scored_at,score_detail",
    "stage_id", open.map((s) => s.id));
  const ids = rows.map((r) => r.id);
  const since = new Date(now.getTime() - 90 * 86_400_000).toISOString();
  const [companies, contacts, tasks, activities, quotes, signals, partners, retention] = await Promise.all([
    inIds<{ id: string; name: string }>("companies", "id,name", "id", rows.flatMap((r) => r.company_id ?? [])),
    inIds<{ id: string; name: string }>("contacts", "id,name", "id", rows.flatMap((r) => r.contact_id ?? [])),
    inIds<{ opportunity_id: string; due_at: string | null }>("tasks", "opportunity_id,due_at", "opportunity_id", ids, (q) => q.is("done_at", null)),
    inIds<{ opportunity_id: string; occurred_at: string }>("activities", "opportunity_id,occurred_at", "opportunity_id", ids, (q) => q.gte("occurred_at", since)),
    inIds<{ id: string; opportunity_id: string }>("quotes", "id,opportunity_id", "opportunity_id", ids),
    all<{ id: string; company_name: string; description: string }>("signals", "id,company_name,description", (q) => q.eq("status", "new")),
    all<{ id: string; name: string; status: string; owner_id: string | null; next_action: string | null; next_action_at: string | null }>(
      "partnerships", "id,name,status,owner_id,next_action,next_action_at", (q) => q.in("status", ["prospect", "contacted", "negotiating", "active"])),
    all<{ id: string; title: string; basis: string; due_on: string }>("retention_actions", "id,title,basis,due_on", (q) => q.eq("status", "open")),
  ]);
  const published = new Set((await inIds<{ quote_id: string }>("quote_versions", "quote_id", "quote_id",
    quotes.map((q) => q.id), (q) => q.eq("status", "published"))).map((v) => v.quote_id));
  const proposed = new Set(quotes.filter((q) => published.has(q.id)).map((q) => q.opportunity_id));

  const responded = await firstResponses(db, workspace.id,
    rows.filter((r) => !r.first_response_at && inboundSince(r)).map((r) => r.id));
  const names = new Map(companies.map((c) => [c.id, c.name])), people = new Map(contacts.map((c) => [c.id, c.name]));
  const lastActivity = new Map<string, string>(), nextTask = new Map<string, string>();
  for (const a of activities) {
    if (a.occurred_at > (lastActivity.get(a.opportunity_id) ?? "")) lastActivity.set(a.opportunity_id, a.occurred_at);
  }
  for (const t of tasks) {
    const cur = nextTask.get(t.opportunity_id);
    if (t.due_at && (!cur || t.due_at < cur)) nextTask.set(t.opportunity_id, t.due_at);
  }
  const dup = duplicates(rows), lead = leadDays(workspace.commercial_rules).total;

  const { calendar } = await loadEmailSettings(db, workspace.id);
  const items = rows.map((r) => {
    const current = open.find((s) => s.id === r.stage_id)!, stage = current.name;
    return oppItem({
      ...r, first_response_at: r.first_response_at ?? responded.get(r.id) ?? null, desired_delivery: r.desired_delivery?.slice(0, 10) ?? null, stage_name: stage,
      companyName: r.company_id ? names.get(r.company_id) ?? null : null,
      contactName: r.contact_id ? people.get(r.contact_id) ?? null : null,
      lastActivityAt: lastActivity.get(r.id) ?? null, taskDueAt: nextTask.get(r.id) ?? null,
      hasProposal: proposed.has(r.id) || ["proposal", "negotiation"].some((k) => stageByKey(open, k as "proposal" | "negotiation")?.id === current.id),
    }, { now, timeZone: workspace.timezone, dup, leadDays: lead, calendar });
  });
  const loose: Loose[] = [
    ...signals.map((s) => ({ id: s.id, section: "sinais" as const, title: s.company_name, detail: s.description, href: "/sinais", ownerId: null, dueAt: null })),
    ...partners.filter((p) => p.next_action_at || p.status === "prospect").map((p) => ({ id: p.id, section: "parceiros" as const, title: p.name,
      detail: p.next_action ?? "definir próximo passo", href: "/parceiros", ownerId: p.owner_id, dueAt: p.next_action_at })),
    ...retention.map((a) => ({ id: a.id, section: "reativacao" as const, title: a.title, detail: a.basis, href: "/carteira",
      ownerId: null, dueAt: `${a.due_on.slice(0, 10)}T23:59:00Z` })),
  ];
  return sortItems([...items, ...loose.map((l) => looseItem(l, now))]);
}

/** Indicadores dos últimos `days` dias. Rascunho, clique e simulação não contam como abordagem. */
export async function loadIndicators(db: SupabaseClient, workspace: Workspace, now = new Date(), days = 30) {
  const { all } = reader(db, workspace.id);
  const from = new Date(now.getTime() - days * 86_400_000).toISOString();
  const lostStages = (await all<{ id: string; name: string; kind: string }>("funnel_stages", "id,name,kind")).filter((s) => s.kind === "lost");
  // Pelo id gravado no histórico (0061); sem ele, pelo nome da época.
  const lost = new Set(lostStages.flatMap((s) => [s.id, s.name]));
  // Só a contagem: não há por que trazer as linhas.
  const total = async (table: string) => {
    const { count, error } = await db.from(table).select("id", { count: "exact", head: true }).eq("workspace_id", workspace.id);
    if (error) throw new Error(error.message);
    return count ?? 0;
  };
  const [opps, companies, contactTotal, contacts, activities, messages] = await Promise.all([
    all<{ id: string; company_id: string | null; qualified_at: string | null; inbound_at: string | null; first_response_at: string | null;
      signal: string; signal_reason: string; dedupe_key: string | null; first_origin: { channel?: string } | null; created_at: string }>(
      "opportunities", "id,company_id,qualified_at,inbound_at,first_response_at,signal,signal_reason,dedupe_key,first_origin,created_at"),
    total("companies"),
    total("contacts"),
    // Para "empresas com contato utilizável", só os contatos ligados a uma empresa.
    all<{ company_id: string; email: string | null; phone: string | null; whatsapp_permission: string; status: string }>(
      "contacts", "company_id,email,phone,whatsapp_permission,status", (q) => q.not("company_id", "is", null)),
    all<{ opportunity_id: string; kind: string; body: string | null; stage_id?: string | null }>("activities", "*",
      (q) => q.gte("occurred_at", from).in("kind", ["contact_manual", "return_manual", "stage"])),
    all<{ opportunity_id: string; status: string }>("outreach_messages", "opportunity_id,status",
      (q) => q.gte("created_at", from).in("status", ["done_manual", "sent", "replied"])),
  ]);
  // Todas as oportunidades da operação estão carregadas: basta filtrar pelo período, sem lotes de ids.
  const conversations = await all<{ opportunity_id: string }>("conversations", "opportunity_id",
    (q) => q.gte("last_inbound_at", from).not("opportunity_id", "is", null));
  const usable = contacts.filter((c) => (c.email || c.phone) && c.whatsapp_permission !== "opted_out" && !["invalid", "outdated", "ineligible"].includes(c.status));
  const count = (ids: string[]) => new Set(ids).size;
  const companyOf = new Map(opps.map((o) => [o.id, o.company_id ?? o.id]));
  const contacted = [...activities.filter((a) => a.kind === "contact_manual").map((a) => a.opportunity_id),
    ...messages.map((m) => m.opportunity_id)];
  const answered = [...activities.filter((a) => a.kind === "return_manual").map((a) => a.opportunity_id),
    ...messages.filter((m) => m.status === "replied").map((m) => m.opportunity_id), ...conversations.map((c) => c.opportunity_id)];
  const responded = await firstResponses(db, workspace.id,
    opps.filter((o) => !o.first_response_at && inboundSince(o)).map((o) => o.id));
  const times = opps.map((o) => ({ ...o, first_response_at: o.first_response_at ?? responded.get(o.id) ?? null })).flatMap((o) => {
    const since = inboundSince(o);
    return since && o.first_response_at && o.first_response_at >= from
      ? [Math.max(0, (Date.parse(o.first_response_at) - Date.parse(since)) / 60_000)] : [];
  });
  return {
    day: today(workspace.timezone, now),
    companies, contacts: contactTotal,
    companiesWithContact: count(usable.map((c) => c.company_id)),
    qualified: count(opps.filter((o) => o.qualified_at && o.qualified_at >= from).map((o) => companyOf.get(o.id)!)),
    contacted: count(contacted.map((id) => companyOf.get(id) ?? id)),
    answered: count(answered.map((id) => companyOf.get(id) ?? id)),
    losses: count(activities.filter((a) => a.kind === "stage" && lost.has(a.stage_id ?? a.body ?? "")).map((a) => a.opportunity_id)),
    responseMinutes: median(times),
  };
}
