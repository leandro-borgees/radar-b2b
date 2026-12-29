/**
 * Saúde da fila e do cron, sem segredos nem texto de erro. O heartbeat é uma linha sentinela em `jobs`
 * (sem operação, já concluída: claim_jobs nunca a pega). Alertas viram `tasks` do tipo system_alert.
 * Jobs presos não precisam de rotina própria: claim_jobs (0006) já retoma os parados há 10 minutos.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export const HEARTBEAT_KEY = "system:heartbeat";
export const ALERT_KIND = "system_alert";
export const HEARTBEAT_ALERT = "health:heartbeat:";
/** O cron roda a cada minuto e um ciclo dura até 4: 5 minutos sem sinal é falha. */
const HEARTBEAT_LIMIT_S = 5 * 60;
const QUEUE_LIMIT_S = 15 * 60;
const STUCK_MS = 10 * 60_000;
/** Falha isolada é rotina (provedor fora, dado inválido) e já vira alerta interno; o monitor externo só a partir daqui. */
const MONITOR_FAILED_24H = 5;

type Db = SupabaseClient;
type Q = { data?: unknown; count?: number | null; error: { message: string } | null };
function ok<T extends Q>(r: T): T {
  if (r.error) throw new Error(r.error.message);
  return r;
}

export async function beat(db: Db, detail: Record<string, unknown> = {}, now = new Date()) {
  ok(await db.from("jobs").upsert({
    workspace_id: null, kind: "system.heartbeat", dedupe_key: HEARTBEAT_KEY, status: "done",
    payload: detail, locked_at: now.toISOString(), run_at: now.toISOString(),
  }, { onConflict: "dedupe_key" }));
}

/** Contagens da fila; com `workspaceId`, só as daquela operação. */
export async function queueHealth(db: Db, now = new Date(), workspaceId?: string) {
  const count = () => {
    const q = db.from("jobs").select("id", { count: "exact", head: true });
    return workspaceId ? q.eq("workspace_id", workspaceId) : q;
  };
  const due = () => {
    const q = db.from("jobs").select("run_at").eq("status", "pending").lte("run_at", now.toISOString());
    return (workspaceId ? q.eq("workspace_id", workspaceId) : q).order("run_at").limit(1);
  };
  const dayAgo = new Date(now.getTime() - 86_400_000).toISOString();
  const [backlog, oldest, failed, stuck] = await Promise.all([
    count().eq("status", "pending").lte("run_at", now.toISOString()),
    due(),
    // jobs não guarda a hora da falha: run_at é reagendado na última tentativa.
    count().eq("status", "failed").gte("run_at", dayAgo),
    count().eq("status", "running").lt("locked_at", new Date(now.getTime() - STUCK_MS).toISOString()),
  ]);
  const first = (ok(oldest).data as { run_at: string }[] | null)?.[0]?.run_at;
  return {
    backlog: ok(backlog).count ?? 0,
    oldestPendingSeconds: first ? Math.max(0, Math.round((now.getTime() - new Date(first).getTime()) / 1000)) : 0,
    failed24h: ok(failed).count ?? 0,
    stuck: ok(stuck).count ?? 0,
  };
}
export type Queue = Awaited<ReturnType<typeof queueHealth>>;

/** Minutos sem sinal antes deste ciclo (ler antes de `beat`); null quando está em dia ou nunca rodou. */
export async function heartbeatGap(db: Db, now = new Date()) {
  const row = ok(await db.from("jobs").select("locked_at").eq("dedupe_key", HEARTBEAT_KEY).maybeSingle()).data as
    { locked_at: string | null } | null;
  const s = row?.locked_at ? (now.getTime() - new Date(row.locked_at).getTime()) / 1000 : 0;
  return s > HEARTBEAT_LIMIT_S ? Math.round(s / 60) : null;
}

export async function readHealth(db: Db, now = new Date()) {
  const row = ok(await db.from("jobs").select("locked_at").eq("dedupe_key", HEARTBEAT_KEY).maybeSingle()).data as
    { locked_at: string | null } | null;
  const heartbeatSeconds = row?.locked_at ? Math.max(0, Math.round((now.getTime() - new Date(row.locked_at).getTime()) / 1000)) : null;
  const queue = await queueHealth(db, now);
  const status: "ok" | "degraded" | "down" = heartbeatSeconds === null || heartbeatSeconds > HEARTBEAT_LIMIT_S ? "down"
    : problems(queue).length ? "degraded" : "ok";
  // Só o que pede intervenção: tarefa presa, fila atrasada ou falhas repetidas.
  const alert = status !== "ok" && (status === "down" || queue.stuck > 0 || queue.oldestPendingSeconds > QUEUE_LIMIT_S || queue.failed24h >= MONITOR_FAILED_24H);
  return { status, alert, heartbeatSeconds, ...queue, checkedAt: now.toISOString() };
}

export function problems(q: Queue) {
  return [
    ...(q.failed24h ? [{ key: "failed", title: `${q.failed24h} tarefa(s) em segundo plano falharam nas últimas 24 h` }] : []),
    ...(q.stuck ? [{ key: "stuck", title: `${q.stuck} tarefa(s) em segundo plano presas há mais de 10 minutos` }] : []),
    ...(q.oldestPendingSeconds > QUEUE_LIMIT_S ? [{ key: "queue", title: `Fila atrasada: ${q.backlog} tarefa(s) aguardando há mais de 15 minutos` }] : []),
  ];
}

/**
 * Um alerta por problema e operação: enquanto houver um aberto não se cria outro, e resolvido hoje
 * só volta amanhã (chave por dia). Devolve quantos criou.
 */
export async function raiseAlerts(db: Db, now = new Date(), gapMinutes: number | null = null) {
  const list = ok(await db.from("workspaces").select("id").order("id").limit(1000)).data as { id: string }[];
  let created = 0;
  for (const { id } of list ?? []) {
    const stopped = gapMinutes === null ? [] : [{ key: "heartbeat", title: `O processamento ficou ${gapMinutes} min sem rodar` }];
    for (const p of [...stopped, ...problems(await queueHealth(db, now, id))]) {
      const open = ok(await db.from("tasks").select("id").eq("workspace_id", id).eq("kind", ALERT_KIND)
        .is("done_at", null).like("dedupe_key", `health:${p.key}:%`).limit(1)).data as unknown[];
      if (open?.length) continue;
      const key = `health:${p.key}:${now.toISOString().slice(0, 10)}`;
      const same = ok(await db.from("tasks").select("id").eq("workspace_id", id).eq("dedupe_key", key).limit(1)).data as unknown[];
      if (same?.length) continue;
      const { error } = await db.from("tasks").insert({ workspace_id: id, kind: ALERT_KIND, dedupe_key: key, title: p.title });
      // 23505: outro ciclo criou o mesmo alerta ao mesmo tempo.
      if (error && error.code !== "23505") throw new Error(error.message);
      if (!error) created++;
    }
  }
  return created;
}
