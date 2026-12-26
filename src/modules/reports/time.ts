/**
 * Tempo de operação. Humano: só o que a pessoa registra, com o método declarado (cronometrado ou estimado).
 * Automatizado: duração medida das execuções de agentes. Não se calcula "economia": a comparação existe
 * apenas nos registros em que a própria pessoa informou o tempo sem o sistema (baseline).
 * Guardado no audit_log (só o servidor grava).
 */
import { z } from "zod";

export const TIME_ACTION = "operation_time";
export const VOID_ACTION = "operation_time_void";
export const METHODS = { timed: "Cronometrado", estimated: "Estimado pela pessoa" } as const;

export const entrySchema = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  activity: z.string().trim().min(2).max(80),
  minutes: z.coerce.number().int().min(1).max(1440),
  method: z.enum(["timed", "estimated"]),
  intervention: z.string().trim().max(200).default(""),
  result: z.string().trim().max(200).default(""),
  baselineMinutes: z.preprocess((v) => (v === "" || v === undefined ? null : v), z.coerce.number().int().min(1).max(1440).nullable()),
});
export type Entry = z.infer<typeof entrySchema> & { id: string };

export function parseEntries(rows: { id: unknown; action: string; entity_id?: string | null; detail: unknown }[]): Entry[] {
  const voided = new Set(rows.filter((r) => r.action === VOID_ACTION).map((r) => r.entity_id));
  return rows.flatMap((r) => {
    if (r.action !== TIME_ACTION || voided.has(String(r.id))) return [];
    const v = entrySchema.safeParse(r.detail);
    return v.success ? [{ ...v.data, id: String(r.id) }] : [];
  });
}

export type Run = { started_at: string; finished_at: string | null; cost_micros: number | string | null; source: string };

export function summarize(entries: Entry[], runs: Run[]) {
  const sum = (list: Entry[]) => list.reduce((n, e) => n + e.minutes, 0);
  const withBase = entries.filter((e) => e.baselineMinutes !== null);
  const finished = runs.filter((r) => r.finished_at);
  const ai = runs.filter((r) => r.source === "ai");
  const activities = [...new Set(entries.map((e) => e.activity))].sort().map((activity) => {
    const list = entries.filter((e) => e.activity === activity);
    return { activity, count: list.length, minutes: sum(list) };
  });
  return {
    human: { count: entries.length, timed: sum(entries.filter((e) => e.method === "timed")), estimated: sum(entries.filter((e) => e.method === "estimated")) },
    comparison: withBase.length
      ? { count: withBase.length, minutes: sum(withBase), baseline: withBase.reduce((n, e) => n + e.baselineMinutes!, 0) } : null,
    automated: {
      runs: finished.length, unfinished: runs.length - finished.length,
      seconds: Math.round(finished.reduce((n, r) => n + Math.max(0, Date.parse(r.finished_at!) - Date.parse(r.started_at)), 0) / 1000),
      costMicros: ai.reduce((n, r) => n + Number(r.cost_micros ?? 0), 0),
      withoutCost: ai.filter((r) => r.cost_micros === null).length,
    },
    activities,
  };
}
