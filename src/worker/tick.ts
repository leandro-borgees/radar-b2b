import { backoffSeconds, type Job, type ModuleJobs } from "@/lib/jobs";
import { adminClient } from "@/lib/supabase/admin";
import { jobs as agents } from "@/modules/agents/jobs";
import { jobs as director } from "@/modules/director/jobs";
import { jobs as intel } from "@/modules/intel/jobs";
import { jobs as cadence } from "@/modules/cadence/jobs";
import { jobs as attendance } from "@/modules/attendance/jobs";
import { jobs as marketing } from "@/modules/marketing/jobs";
import { jobs as studio } from "@/modules/studio/jobs";
import { jobs as partnerships } from "@/modules/partnerships/jobs";
import { jobs as tenders } from "@/modules/tenders/jobs";
import { jobs as retention } from "@/modules/retention/jobs";
import { jobs as seasonal } from "@/modules/seasonal/jobs";
import { jobs as learning } from "@/modules/learning/jobs";
import { jobs as scoring } from "@/modules/scoring/jobs";
import { jobs as ads } from "@/modules/ads/jobs";
import { jobs as contacts } from "@/modules/contacts/jobs";
import { jobs as maintenance } from "@/modules/maintenance/jobs";
import { sendAlerts } from "@/modules/alerts/send";
import { beat, heartbeatGap, raiseAlerts } from "@/modules/health/service";
import { EmergencyHold, parkJob } from "@/modules/maintenance/emergency";
import { holdIfPaused } from "@/modules/maintenance/pause";
import { jobs as connectors } from "@/modules/connectors/jobs";
import { jobs as meetings } from "@/modules/meetings/jobs";
import { jobs as radar } from "@/modules/radar/jobs";
import { jobs as reactivation } from "@/modules/reactivation/jobs";
import { jobs as processes } from "@/modules/processes/jobs";
import { jobs as pncp } from "@/modules/signals/pncp-jobs";
import { jobs as whatsapp } from "@/modules/whatsapp/jobs";

const modules: ModuleJobs[] = [radar, whatsapp, ads, reactivation, maintenance, contacts, pncp,
  agents, director, intel, cadence, attendance, marketing, studio, partnerships, tenders, retention, learning, scoring, processes, seasonal, connectors, meetings];
const handlers = Object.assign({}, ...modules.map((m) => m.handlers));
const db = adminClient();

async function run(job: Job, hardDeadline: number) {
  try {
    const handler = handlers[job.kind];
    if (!handler) throw new Error(`Sem executor para ${job.kind}`);
    if (await holdIfPaused(db, job)) return;
    await handler(job, db, hardDeadline);
    // Só conclui se o job ainda é desta execução (não foi cancelado nem reivindicado de novo).
    await db.from("jobs").update({ status: "done", last_error: null }).eq("id", job.id)
      .eq("status", "running").eq("attempts", job.attempts);
    console.log(JSON.stringify({ level: "info", job: job.id, kind: job.kind, status: "done" }));
  } catch (e) {
    // Emergência ativada no meio da execução: retém sem gastar tentativa.
    if (e instanceof EmergencyHold) return void await parkJob(db, job);
    const message = e instanceof Error ? e.message : String(e);
    const final = job.attempts >= job.max_attempts;
    await db.from("jobs").update({
      status: final ? "failed" : "pending",
      last_error: message.slice(0, 500),
      run_at: new Date(Date.now() + backoffSeconds(job.attempts) * 1000).toISOString(),
    }).eq("id", job.id).eq("status", "running").eq("attempts", job.attempts);
    console.error(JSON.stringify({ level: "error", job: job.id, kind: job.kind, final, message }));
  }
}

/**
 * Um ciclo: agenda e executa jobs até `budgetMs`. Usado pelo worker local e pelo cron da hospedagem.
 * `limitMs` é quando o processo é encerrado: jobs longos que não caibam ficam para o próximo ciclo.
 */
export async function tick(budgetMs = Infinity, limitMs = Infinity) {
  const started = Date.now(), deadline = started + budgetMs;
  // Saúde nunca impede a fila de rodar.
  const health = (fn: () => Promise<unknown>) => fn().catch((e: Error) => console.error(JSON.stringify({ level: "error", health: e.message })));
  let gap: number | null = null;
  await health(async () => { gap = await heartbeatGap(db); });
  await health(() => beat(db));
  for (const m of modules) {
    await m.schedule?.(db).catch((e: Error) => console.error(JSON.stringify({ level: "error", scheduler: e.message })));
  }
  // Um por vez: um job reivindicado não fica esperando a fila do lote expirar.
  for (let i = 0; i < 25 && Date.now() < deadline; i++) {
    const { data, error } = await db.rpc("claim_jobs", { batch: 1 });
    if (error) throw new Error(error.message);
    const [job] = (data ?? []) as Job[];
    if (!job) break;
    await run(job, started + limitMs);
  }
  await health(() => beat(db, { durationMs: Date.now() - started }));
  await health(() => raiseAlerts(db, new Date(), gap));
  await health(() => sendAlerts(db));
}
