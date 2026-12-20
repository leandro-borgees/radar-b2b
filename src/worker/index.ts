import { backoffSeconds, type Job, type ModuleJobs } from "@/lib/jobs";
import { adminClient } from "@/lib/supabase/admin";
import { jobs as ads } from "@/modules/ads/jobs";
import { jobs as radar } from "@/modules/radar/jobs";
import { jobs as reactivation } from "@/modules/reactivation/jobs";
import { jobs as whatsapp } from "@/modules/whatsapp/jobs";

const modules: ModuleJobs[] = [radar, whatsapp, ads, reactivation];
const handlers = Object.assign({}, ...modules.map((m) => m.handlers));
const db = adminClient();
const once = process.argv.includes("--once");

async function run(job: Job) {
  try {
    const handler = handlers[job.kind];
    if (!handler) throw new Error(`Sem executor para ${job.kind}`);
    await handler(job, db);
    await db.from("jobs").update({ status: "done", last_error: null }).eq("id", job.id);
    console.log(JSON.stringify({ level: "info", job: job.id, kind: job.kind, status: "done" }));
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const final = job.attempts >= job.max_attempts;
    await db.from("jobs").update({
      status: final ? "failed" : "pending",
      last_error: message.slice(0, 500),
      run_at: new Date(Date.now() + backoffSeconds(job.attempts) * 1000).toISOString(),
    }).eq("id", job.id);
    console.error(JSON.stringify({ level: "error", job: job.id, kind: job.kind, final, message }));
  }
}

async function tick() {
  for (const m of modules) {
    await m.schedule?.(db).catch((e: Error) => console.error(JSON.stringify({ level: "error", scheduler: e.message })));
  }
  // Um por vez: um job reivindicado não fica esperando a fila do lote expirar.
  for (let i = 0; i < 25; i++) {
    const { data, error } = await db.rpc("claim_jobs", { batch: 1 });
    if (error) throw new Error(error.message);
    const [job] = (data ?? []) as Job[];
    if (!job) break;
    await run(job);
  }
}

async function main() {
  do {
    await tick().catch((e: Error) => console.error(JSON.stringify({ level: "error", tick: e.message })));
    if (!once) await new Promise((r) => setTimeout(r, 30_000));
  } while (!once);
}
void main();
