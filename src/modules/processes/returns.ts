/**
 * Retorno operacional consolidado (R38-18): custo de IA registrado, frequência, tempo poupado, falhas e
 * intervenções. É produtividade, nunca faturamento; custo em US$ e tempo/R$ não se somam.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { processMetrics, type ProcessRow } from "./runs";

export type BaselineKind = "measured" | "estimated";

/** Sem a migração 0062 (ou sem marca), a referência vale como estimada. */
export async function baselineKinds(db: SupabaseClient, ws: string) {
  const r = await db.from("processes").select("id,baseline_kind").eq("workspace_id", ws);
  if (r.error) return new Map<string, BaselineKind>();
  return new Map((r.data as { id: string; baseline_kind: BaselineKind | null }[]).map((p) => [p.id, p.baseline_kind ?? "estimated"]));
}

export async function operationalReturn(db: SupabaseClient, ws: string, processes: ProcessRow[], days = 30, now = new Date()) {
  const since = new Date(now.getTime() - days * 86_400_000);
  const kinds = await baselineKinds(db, ws);
  const total = {
    days, runs: 0, done: 0, failed: 0, intervened: 0, aiCostMicros: 0, unpricedRuns: 0,
    /** null = nenhuma referência desse tipo com execução concluída (não é zero). */
    saved: { measured: null as number | null, estimated: null as number | null },
    avoidedCents: { measured: null as number | null, estimated: null as number | null },
    withoutBaseline: 0,
  };
  const measured = await Promise.all(processes.map(async (p) => [p, await processMetrics(db, ws, p, since)] as const));
  for (const [p, m] of measured) {
    total.runs += m.runs; total.done += m.done; total.failed += m.failed; total.intervened += m.runsWithIntervention;
    total.aiCostMicros += m.aiCostMicros; total.unpricedRuns += m.unpricedRuns;
    const kind = kinds.get(p.id) ?? "estimated";
    if (m.savedMinutes !== null) total.saved[kind] = (total.saved[kind] ?? 0) + m.savedMinutes;
    else if (m.done) total.withoutBaseline++;
    if (m.avoidedCents !== null) total.avoidedCents[kind] = (total.avoidedCents[kind] ?? 0) + m.avoidedCents;
  }
  const finished = total.done + total.failed;
  return {
    ...total,
    runsPerWeek: (total.runs / days) * 7,
    failureRate: finished ? total.failed / finished : null,
    interventionRate: total.runs ? total.intervened / total.runs : null,
  };
}
