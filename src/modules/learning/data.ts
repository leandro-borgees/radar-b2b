/** Monta os fatos por oportunidade até uma data de corte, sem usar nada registrado depois dela. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAll } from "@/modules/reports/fetch";
import { channelOf, localDay } from "@/modules/reports/metrics";
import type { Fact } from "./stats";

type Row = Record<string, unknown>;
const all = (db: SupabaseClient, ws: string, table: string, cols: string) =>
  fetchAll<Row>((a, b) => db.from(table).select(cols).eq("workspace_id", ws).order("id").range(a, b));

export async function loadFacts(db: SupabaseClient, ws: string, o: { from: string; to: string; timezone: string }) {
  const day = (v: unknown) => (v ? localDay(String(v), o.timezone) : null);
  const by = (v: unknown) => { const d = day(v); return d !== null && d <= o.to; };
  const opps = (await all(db, ws, "opportunities",
    "id,company_id,created_at,qualified_at,won_at,loss_reason,attributed_origin,signal,score_class,scored_at,owner_id"))
    .filter((x) => { const d = day(x.created_at)!; return d >= o.from && d <= o.to; });
  if (!opps.length) return [] as Fact[];
  const companies = new Map((await all(db, ws, "companies", "id,segment,zone,state")).map((c) => [c.id, c]));
  const quotes = await all(db, ws, "quotes", "id,opportunity_id");
  const versions = await all(db, ws, "quote_versions", "id,quote_id,version,status,items,total_cents,published_at");
  const tasks = await all(db, ws, "agent_tasks", "id,agent,input,status,finished_at");
  const aiRuns = new Set((await all(db, ws, "agent_runs", "id,task_id,source")).filter((r) => r.source === "ai").map((r) => r.task_id));
  // A data da perda vem do histórico de etapas.
  const stages = (await all(db, ws, "activities", "id,opportunity_id,kind,occurred_at")).filter((a) => a.kind === "stage");

  const versionsByOpp = new Map<string, Row[]>();
  const oppOfQuote = new Map(quotes.map((q) => [q.id, String(q.opportunity_id)]));
  for (const v of versions) {
    if (!by(v.published_at)) continue;
    const id = oppOfQuote.get(v.quote_id);
    if (id) (versionsByOpp.get(id) ?? versionsByOpp.set(id, []).get(id)!).push(v);
  }
  const taskByOpp = new Map<string, Row[]>();
  for (const t of tasks) {
    const id = (t.input as { opportunityId?: string } | null)?.opportunityId;
    if (id && t.status === "done" && by(t.finished_at) && aiRuns.has(t.id)) (taskByOpp.get(id) ?? taskByOpp.set(id, []).get(id)!).push(t);
  }

  return opps.map((x): Fact => {
    const id = String(x.id), company = companies.get(x.company_id);
    const won = by(x.won_at);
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
    return {
      id, createdOn: day(x.created_at)!, qualified: by(x.qualified_at), proposal: published.length > 0, won, lost,
      valueCents: won && approved?.status === "approved" ? Number(approved.total_cents) : null,
      aiAssisted: agents.length > 0,
      cohort: day(x.created_at)!.slice(0, 7), origin: origin === "unknown" ? null : origin,
      segment: (company?.segment as string) || null, signal: (x.signal as string) || null,
      scoreClass: scoreValid ? (x.score_class as string) || null : null, product: top?.description || null,
      region: (company?.zone as string) || (company?.state as string) || null, owner: (x.owner_id as string) || null,
      agent: agents.length ? agents.join(" + ") : null,
    };
  });
}
