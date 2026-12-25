import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAll } from "@/modules/reports/fetch";
import { assignVariant, experimentResult } from "./stats";

type Row = Record<string, unknown>;
const all = (db: SupabaseClient, ws: string, table: string, cols: string) =>
  fetchAll<Row>((a, b) => db.from(table).select(cols).eq("workspace_id", ws).order("id").range(a, b));
export const METRIC_LABEL = { reply: "Resposta", qualified: "Qualificação", proposal: "Proposta", won: "Venda" } as const;
export type ExperimentMetric = keyof typeof METRIC_LABEL;
export type Experiment = { id: string; name: string; hypothesis: string; metric: ExperimentMetric; variants: string[];
  min_sample: number; status: "draft" | "running" | "stopped" | "concluded"; version: number;
  started_at: string | null; ended_at: string | null; result: unknown };
export const EXPERIMENT_COLS = "id,name,hypothesis,metric,variants,min_sample,status,version,started_at,ended_at,result";

/** Sorteia (de forma determinística) oportunidades criadas após o início e fora de outro experimento ativo. */
export async function assignOpportunities(db: SupabaseClient, ws: string, e: Experiment) {
  if (e.status !== "running" || !e.started_at) throw new Error("O experimento não está em andamento.");
  const running = new Set((await all(db, ws, "experiments", "id,status")).filter((x) => x.status === "running").map((x) => x.id));
  running.add(e.id);
  const taken = new Set((await all(db, ws, "experiment_assignments", "id,experiment_id,opportunity_id"))
    .filter((a) => running.has(a.experiment_id as string)).map((a) => a.opportunity_id));
  const start = Date.parse(e.started_at);
  const fresh = (await all(db, ws, "opportunities", "id,created_at,won_at,loss_reason"))
    .filter((o) => !o.won_at && !o.loss_reason && !taken.has(o.id) && Date.parse(String(o.created_at)) >= start);
  if (fresh.length) {
    const { error } = await db.from("experiment_assignments").insert(fresh.map((o) => ({
      workspace_id: ws, experiment_id: e.id, opportunity_id: o.id, variant: assignVariant(e.id, e.version, String(o.id), e.variants),
    })));
    if (error) throw new Error(error.message);
  }
  return fresh.length;
}

/** Só conta o que aconteceu depois da atribuição (e antes do encerramento). */
export async function measureExperiment(db: SupabaseClient, ws: string, e: Experiment) {
  const assignments = (await all(db, ws, "experiment_assignments", "id,experiment_id,opportunity_id,variant,assigned_at"))
    .filter((a) => a.experiment_id === e.id);
  const events = new Map<string, string[]>();
  const add = (id: unknown, at: unknown) => { if (id && at) (events.get(String(id)) ?? events.set(String(id), []).get(String(id))!).push(String(at)); };
  if (e.metric === "qualified" || e.metric === "won") {
    for (const o of await all(db, ws, "opportunities", "id,qualified_at,won_at")) add(o.id, e.metric === "won" ? o.won_at : o.qualified_at);
  } else if (e.metric === "proposal") {
    const quotes = new Map((await all(db, ws, "quotes", "id,opportunity_id")).map((q) => [q.id, q.opportunity_id]));
    for (const v of await all(db, ws, "quote_versions", "id,quote_id,published_at")) add(quotes.get(v.quote_id), v.published_at);
  } else {
    const conversations = new Map((await all(db, ws, "conversations", "id,opportunity_id")).map((c) => [c.id, c.opportunity_id]));
    for (const m of await all(db, ws, "messages", "id,conversation_id,direction,created_at")) {
      if (m.direction === "in") add(conversations.get(m.conversation_id), m.created_at);
    }
    for (const m of await all(db, ws, "outreach_messages", "id,opportunity_id,direction,status,occurred_at,created_at")) {
      if (m.direction === "in" || m.status === "replied") add(m.opportunity_id, m.occurred_at ?? m.created_at);
    }
  }
  const end = e.ended_at ? Date.parse(e.ended_at) : Infinity;
  return experimentResult(e.variants, assignments.map((a) => ({
    variant: String(a.variant),
    success: (events.get(String(a.opportunity_id)) ?? []).some((at) => Date.parse(at) >= Date.parse(String(a.assigned_at)) && Date.parse(at) <= end),
  })), e.min_sample);
}
