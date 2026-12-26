/** Monta os fatos por oportunidade até uma data de corte, sem usar nada registrado depois dela. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { CONTACT_CHANNELS, messageFact, outreachFact } from "@/modules/marketing/contact-channels";
import { fetchAll } from "@/modules/reports/fetch";
import { channelOf, isOrder, localDay, stillWon } from "@/modules/reports/metrics";
import { loadExclusions, loadSales } from "@/modules/reports/sales";
import { CRITERIA } from "@/modules/scoring/score";
import type { Fact } from "./stats";

type Row = Record<string, unknown>;
const all = (db: SupabaseClient, ws: string, table: string, cols: string) =>
  fetchAll<Row>((a, b) => db.from(table).select(cols).eq("workspace_id", ws).order("id").range(a, b));

/** Dias entre a entrada e a data pedida (entrega ou evento), em faixas. */
export function leadTimeBand(createdOn: string, target: string | null) {
  if (!target) return null;
  const days = Math.round((Date.parse(target.slice(0, 10)) - Date.parse(createdOn)) / 86_400_000);
  if (days < 0) return "data já passada";
  return days <= 14 ? "até 14 dias" : days <= 30 ? "15 a 30 dias" : days <= 60 ? "31 a 60 dias" : days <= 90 ? "61 a 90 dias" : "mais de 90 dias";
}

export async function loadFacts(db: SupabaseClient, ws: string, o: { from: string; to: string; timezone: string }) {
  const day = (v: unknown) => (v ? localDay(String(v), o.timezone) : null);
  const by = (v: unknown) => { const d = day(v); return d !== null && d <= o.to; };
  let opps = (await all(db, ws, "opportunities",
    "id,company_id,created_at,qualified_at,won_at,loss_reason,attributed_origin,signal,score_class,score_detail,scored_at,owner_id,event_id,stage_id,desired_delivery"))
    .filter((x) => { const d = day(x.created_at)!; return d >= o.from && d <= o.to; });
  const { ids: excluded } = await loadExclusions(db, ws);
  opps = opps.filter((x) => !excluded.has(String(x.id)));
  if (!opps.length) return [] as Fact[];
  const companies = new Map((await all(db, ws, "companies", "id,segment,zone,state")).map((c) => [c.id, c]));
  const quotes = await all(db, ws, "quotes", "id,opportunity_id");
  const versions = await all(db, ws, "quote_versions", "id,quote_id,version,status,items,total_cents,published_at");
  const tasks = await all(db, ws, "agent_tasks", "id,agent,input,status,finished_at,dedupe_key");
  const aiRuns = new Set((await all(db, ws, "agent_runs", "id,task_id,source")).filter((r) => r.source === "ai").map((r) => r.task_id));
  // A data da perda vem do histórico de etapas.
  const stages = (await all(db, ws, "activities", "id,opportunity_id,kind,occurred_at")).filter((a) => a.kind === "stage");

  const events = new Map((await all(db, ws, "events", "id,source_id,starts_on")).map((e) => [e.id, e]));
  const sources = new Map((await all(db, ws, "event_sources", "id,name")).map((s) => [s.id, String(s.name)]));
  const funnel = await all(db, ws, "funnel_stages", "id,name,kind");
  const stageNames = new Map(funnel.map((s) => [s.id, String(s.name)]));
  const stageKinds = new Map(funnel.map((s) => [s.id, String(s.kind)]));
  const experiments = new Map((await all(db, ws, "experiments", "id,name,version")).map((e) => [e.id, `${e.name} v${e.version}`]));
  const assigned = new Map<unknown, string>();
  for (const a of await all(db, ws, "experiment_assignments", "id,experiment_id,opportunity_id,variant,assigned_at")) {
    if (by(a.assigned_at) && experiments.has(a.experiment_id)) assigned.set(a.opportunity_id, `${experiments.get(a.experiment_id)}: ${a.variant}`);
  }

  // Canal do primeiro contato real: rascunho, simulação, recusa e falha não contam.
  const contacts = [
    ...(await all(db, ws, "outreach_messages", "id,channel,status,context,opportunity_id,created_at,occurred_at"))
      .map((m) => outreachFact(m as never)),
  ];
  const conversations = new Map((await all(db, ws, "conversations", "id,phone,opportunity_id")).map((c) => [c.id, c]));
  for (const m of await all(db, ws, "messages", "id,conversation_id,direction,status,created_at")) {
    const c = conversations.get(m.conversation_id);
    const f = c && messageFact(m as never, String(c.phone), (c.opportunity_id as string) || null);
    if (f) contacts.push(f);
  }
  const channelByOpp = new Map<string, { at: number; label: string }>();
  for (const f of contacts) {
    const real = ["sent", "delivered", "manual"].includes(f.state) || (f.channel === "webchat" && f.state === "inbound");
    const at = new Date(f.at).getTime();
    if (!f.opportunityId || !real || !by(new Date(at).toISOString()) || (channelByOpp.get(f.opportunityId)?.at ?? Infinity) <= at) continue;
    channelByOpp.set(f.opportunityId, { at, label: CONTACT_CHANNELS.find((c) => c.key === f.channel)!.label });
  }

  const versionsByOpp = new Map<string, Row[]>();
  const oppOfQuote = new Map(quotes.map((q) => [q.id, String(q.opportunity_id)]));
  for (const v of versions) {
    if (!by(v.published_at)) continue;
    const id = oppOfQuote.get(v.quote_id);
    if (id) (versionsByOpp.get(id) ?? versionsByOpp.set(id, []).get(id)!).push(v);
  }
  // Skill usada na oportunidade: a registrada na qualificação e a sugestão de proposta concluída.
  const skills = new Map<string, Set<string>>();
  const used = (opp: unknown, label: string) => (skills.get(String(opp)) ?? skills.set(String(opp), new Set()).get(String(opp))!).add(label);
  for (const q of await all(db, ws, "lead_qualifications", "id,opportunity_id,data,updated_at")) {
    const s = (q.data as { skill?: { slug?: string; number?: number } | null } | null)?.skill;
    if (s?.slug && by(q.updated_at)) used(q.opportunity_id, `${s.slug} v${s.number}`);
  }
  const proposalTasks = tasks.filter((t) => t.status === "done" && by(t.finished_at) && String(t.dedupe_key ?? "").startsWith("proposal-skill:"));
  if (proposalTasks.length) {
    const versionOf = new Map((await all(db, ws, "skill_versions", "id,number,skill_id")).map((v) => [String(v.id), v]));
    const slugOf = new Map((await all(db, ws, "skills", "id,slug")).map((s) => [s.id, String(s.slug)]));
    for (const t of proposalTasks) {
      const [, quoteVersionId, skillVersionId] = String(t.dedupe_key).split(":");
      const quoteId = versions.find((v) => v.id === quoteVersionId)?.quote_id;
      const opp = quotes.find((q) => q.id === quoteId)?.opportunity_id, sv = versionOf.get(skillVersionId);
      if (opp && sv) used(opp, `${slugOf.get(sv.skill_id)} v${sv.number}`);
    }
  }
  const taskByOpp = new Map<string, Row[]>();
  for (const t of tasks) {
    const id = (t.input as { opportunityId?: string } | null)?.opportunityId;
    if (id && t.status === "done" && by(t.finished_at) && aiRuns.has(t.id)) (taskByOpp.get(id) ?? taskByOpp.set(id, []).get(id)!).push(t);
  }

  // Mesma regra de pedido do painel e da meta: sem reabertos, perdidos ou cancelados.
  const kept = (x: Row) => ({ ...x, stage_kind: stageKinds.get(x.stage_id) }) as unknown as Parameters<typeof isOrder>[0];
  const sales = await loadSales(db, ws, opps.filter((x) => stillWon(kept(x))).map((x) => String(x.id)));

  return opps.map((x): Fact => {
    const id = String(x.id), company = companies.get(x.company_id);
    const won = by(x.won_at) && isOrder(kept(x), sales);
    const lostAt = stages.filter((a) => a.opportunity_id === id).map((a) => String(a.occurred_at)).sort().pop();
    const lost = !won && !!x.loss_reason && (!lostAt || by(lostAt));
    const published = versionsByOpp.get(id) ?? [];
    const latest = [...published].sort((a, b) => Number(b.version) - Number(a.version));
    const approved = latest.find((v) => v.status === "approved") ?? latest[0];
    const items = (approved?.items ?? []) as { description?: string; quantity?: number; unit_price_cents?: number }[];
    const top = [...items].sort((a, b) => (b.quantity ?? 0) * (b.unit_price_cents ?? 0) - (a.quantity ?? 0) * (a.unit_price_cents ?? 0))[0];
    // Score calculado depois do desfecho carregaria informação do futuro: conta como ausente.
    const outcomeAt = won ? String(x.won_at) : lost ? lostAt : null;
    const scoreValid = by(x.scored_at) && (!outcomeAt || Date.parse(String(x.scored_at)) <= Date.parse(outcomeAt));
    const agents = [...new Set((taskByOpp.get(id) ?? []).map((t) => String(t.agent)))].sort();
    const origin = channelOf(x as never);
    const link = (x.attributed_origin ?? {}) as { utm_source?: string; utm_campaign?: string; campaign_id?: string };
    const event = events.get(x.event_id);
    const lines = (x.score_detail as { lines?: { key: string; weight: number }[] } | null)?.lines ?? [];
    const used = CRITERIA.map((k) => lines.find((l) => l.key === k)?.weight);
    return {
      id, createdOn: day(x.created_at)!, qualified: by(x.qualified_at), proposal: published.length > 0, won, lost,
      valueCents: won && approved?.status === "approved" ? Number(approved.total_cents) : null,
      aiAssisted: agents.length > 0,
      cohort: day(x.created_at)!.slice(0, 7), origin: origin === "unknown" ? null : origin,
      segment: (company?.segment as string) || null, signal: (x.signal as string) || null,
      scoreClass: scoreValid ? (x.score_class as string) || null : null, product: top?.description || null,
      region: (company?.zone as string) || (company?.state as string) || null, owner: (x.owner_id as string) || null,
      agent: agents.length ? agents.join(" + ") : null,
      skill: skills.has(id) ? [...skills.get(id)!].sort().join(" + ") : null,
      channel: channelByOpp.get(id)?.label ?? null,
      source: sources.get(event?.source_id) || link.utm_source || null,
      campaign: link.utm_campaign || link.campaign_id || null,
      leadTime: leadTimeBand(day(x.created_at)!, (x.desired_delivery ?? event?.starts_on ?? null) as string | null),
      stage: stageNames.get(x.stage_id) ?? null,
      // Ordem: intenção/ICP/prazo/potencial/contato/região.
      strategy: scoreValid && used.every((w) => w !== undefined) ? `pesos ${used.join("/")}` : null,
      experiment: assigned.get(id) ?? null,
    };
  });
}
