import type { SupabaseClient } from "@supabase/supabase-js";
import { loadSuppressions } from "@/modules/cadence/context";
import { contactBlock } from "@/modules/cadence/eligibility";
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

/**
 * Regras do experimento. Ficam em experiments.result.config (jsonb já existente), gravadas na criação
 * e preservadas na conclusão.
 */
export type ExperimentConfig = { variable?: string; days?: number; maxAssignments?: number; maxOptOutPct?: number;
  segments?: string[]; scoreClasses?: string[] };
export type Approval = { by: string; at: string; pin: unknown };
export type Rollback = { by: string; at: string; reason: string; control: string };
type Stored = { config?: ExperimentConfig; approval?: Approval; rollback?: Rollback } | null;
export const approvalOf = (e: Pick<Experiment, "result">) => (e.result as Stored)?.approval ?? null;
export const rollbackOf = (e: Pick<Experiment, "result">) => (e.result as Stored)?.rollback ?? null;

/** O que a aprovação fixa: mudou qualquer item, precisa aprovar de novo. */
const pinOf = (e: Experiment) => ({ hypothesis: e.hypothesis, metric: e.metric, variants: e.variants, min_sample: e.min_sample,
  config: (e.result as Stored)?.config ?? {} });
const stable = (v: unknown): string => JSON.stringify(v, (_, x) => x && typeof x === "object" && !Array.isArray(x)
  ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x);
export const isApproved = (e: Experiment) => !!approvalOf(e) && stable(approvalOf(e)!.pin) === stable(pinOf(e));

const save = async (db: SupabaseClient, ws: string, e: Experiment, patch: Record<string, unknown>, from: Experiment["status"]) => {
  const r = await db.from("experiments").update(patch).eq("workspace_id", ws).eq("id", e.id).eq("status", from).select("id");
  if (r.error || !r.data?.length) throw new Error(r.error?.message ?? "O experimento não está nesta situação.");
};

/** Só o proprietário chama (a tela confere o papel; a 0061 confere de novo no banco). */
export async function approveExperiment(db: SupabaseClient, ws: string, e: Experiment, userId: string, now = new Date()) {
  if (e.status !== "draft") throw new Error("Só um rascunho é aprovado.");
  await save(db, ws, e, { result: { ...(e.result as object | null), approval: { by: userId, at: now.toISOString(), pin: pinOf(e) } } }, "draft");
}

export async function startExperiment(db: SupabaseClient, ws: string, e: Experiment, now = new Date()) {
  if (!isApproved(e)) throw new Error("O proprietário precisa aprovar o experimento antes de iniciar.");
  await save(db, ws, e, { status: "running", started_at: now.toISOString() }, "draft");
}

/** Volta à prática anterior (variante de controle): para a alocação e registra quem e por quê. Atribuições ficam. */
export async function rollbackExperiment(db: SupabaseClient, ws: string, e: Experiment, userId: string, reason: string, now = new Date()) {
  if (e.status === "draft") throw new Error("O experimento ainda não começou.");
  if (rollbackOf(e)) throw new Error("A reversão já foi registrada.");
  if (reason.trim().length < 5) throw new Error("Informe o motivo da reversão.");
  const rollback: Rollback = { by: userId, at: now.toISOString(), reason: reason.trim().slice(0, 500), control: e.variants[0] };
  const result = { ...(e.result as object | null), rollback };
  await save(db, ws, e, { result, ...(e.status === "running" ? { status: "stopped", ended_at: now.toISOString() } : {}) }, e.status);
}
export const DEFAULT_CONFIG = { days: 60, maxAssignments: 1000, maxOptOutPct: 10 };
export const configOf = (e: Pick<Experiment, "result">): ExperimentConfig =>
  
  // Período e teto só valem quando registrados (experimentos antigos não ganham prazo retroativo); a parada por descadastro vale sempre.
  ({ maxOptOutPct: DEFAULT_CONFIG.maxOptOutPct, ...((e.result as { config?: ExperimentConfig } | null)?.config ?? {}) });
/** Fim do período: o menor entre o encerramento registrado e o prazo configurado. */
export function periodEnd(e: Experiment) {
  const { days } = configOf(e);
  const limit = e.started_at && days ? Date.parse(e.started_at) + days * 86_400_000 : Infinity;
  return Math.min(limit, e.ended_at ? Date.parse(e.ended_at) : Infinity);
}
/** Abaixo disso, a taxa de descadastro ainda não diz nada. */
const OPT_OUT_BASE = 10;

/**
 * Sorteia (de forma determinística) oportunidades elegíveis criadas após o início e fora de outro
 * experimento ativo. Quem se descadastrou ou está suprimido nunca entra. Aplica as regras de parada.
 */
export async function assignOpportunities(db: SupabaseClient, ws: string, e: Experiment, now = new Date()) {
  if (e.status !== "running" || !e.started_at) throw new Error("O experimento não está em andamento.");
  const config = configOf(e);
  if (now.getTime() > periodEnd(e)) throw new Error("O período terminou: conclua o experimento.");
  const running = new Set((await all(db, ws, "experiments", "id,status")).filter((x) => x.status === "running").map((x) => x.id));
  running.add(e.id);
  const assigned = await all(db, ws, "experiment_assignments", "id,experiment_id,opportunity_id");
  const mine = assigned.filter((a) => a.experiment_id === e.id);
  const taken = new Set(assigned.filter((a) => running.has(a.experiment_id as string)).map((a) => a.opportunity_id));
  const opps = await all(db, ws, "opportunities", "id,company_id,contact_id,score_class,created_at,won_at,loss_reason");
  const contacts = new Map((await all(db, ws, "contacts", "id,email,phone,whatsapp_permission")).map((c) => [c.id, c]));
  const suppressions = await loadSuppressions(db, ws);
  const refused = (contactId: unknown) => {
    const c = contacts.get(contactId);
    return !!c && !!contactBlock(c as never, suppressions);
  };

  const byId = new Map(opps.map((o) => [o.id, o]));
  const out = mine.filter((a) => refused(byId.get(a.opportunity_id)?.contact_id)).length;
  if (mine.length >= OPT_OUT_BASE && (out / mine.length) * 100 > config.maxOptOutPct!) {
    const r = await db.from("experiments").update({ status: "stopped", ended_at: now.toISOString() }).eq("workspace_id", ws).eq("id", e.id);
    if (r.error) throw new Error(r.error.message);
    throw new Error(`Experimento interrompido: ${out} de ${mine.length} contatos atribuídos se descadastraram ou foram suprimidos (limite ${config.maxOptOutPct}%).`);
  }
  const room = (config.maxAssignments ?? Infinity) - mine.length;
  if (room <= 0) throw new Error("Limite de atribuições atingido: conclua o experimento.");

  const segments = config.segments?.length
    ? new Map((await all(db, ws, "companies", "id,segment")).map((c) => [c.id, String(c.segment ?? "").toLowerCase()])) : null;
  const wanted = new Set(config.segments?.map((s) => s.toLowerCase()));
  const start = Date.parse(e.started_at);
  const fresh = opps.filter((o) => !o.won_at && !o.loss_reason && !taken.has(o.id) && Date.parse(String(o.created_at)) >= start
    && !refused(o.contact_id)
    && (!config.scoreClasses?.length || config.scoreClasses.includes(String(o.score_class)))
    && (!segments || wanted.has(segments.get(o.company_id) ?? "")))
    .slice(0, room);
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
  const end = periodEnd(e);
  return experimentResult(e.variants, assignments.map((a) => ({
    variant: String(a.variant),
    success: (events.get(String(a.opportunity_id)) ?? []).some((at) => Date.parse(at) >= Date.parse(String(a.assigned_at)) && Date.parse(at) <= end),
  })), e.min_sample);
}
