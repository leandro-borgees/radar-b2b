/** Verificações, inventário do lote (test_runs) e limpeza. */
import { randomBytes, randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { publishableKey, supabaseUrl } from "@/lib/env";
import { adminClient } from "@/lib/supabase/admin";
import { forbidInWrites } from "./e2e-guard";

export const admin = adminClient();

// ---------- verificações ----------
export const results: { name: string; ok: boolean; detail?: string }[] = [];
const logged: string[] = [];
const realError = console.error.bind(console);
// Módulos engolem falhas em console.error (CRM da cotação, conversões): contamos para não mascarar.
console.error = (...args: unknown[]) => { logged.push(args.map(String).join(" ").slice(0, 300)); realError(...args); };

export async function check(name: string, fn: () => Promise<unknown> | unknown) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`PASSOU  ${name}`);
  } catch (e) {
    const detail = (e instanceof Error ? e.message : String(e)).slice(0, 400);
    results.push({ name, ok: false, detail });
    console.log(`FALHOU  ${name} :: ${detail}`);
  }
}

/** Um cenário interrompido vira FALHOU e não impede os seguintes. */
export async function scenario(name: string, fn: () => Promise<void>) {
  console.log(`\n=== ${name} ===`);
  const before = logged.length;
  try {
    await fn();
  } catch (e) {
    await check(`${name}: cenário interrompido`, () => { throw e; });
  }
  await check(`${name}: nenhum erro engolido pelos módulos`, () => ok(logged.length === before, logged.slice(before).join(" | ")));
}

export function ok(condition: unknown, message = "condição falsa"): asserts condition {
  if (!condition) throw new Error(message);
}
export function eq(actual: unknown, expected: unknown, what = "valor") {
  ok(JSON.stringify(actual) === JSON.stringify(expected), `${what}: esperado ${JSON.stringify(expected)}, veio ${JSON.stringify(actual)}`);
}

type Res = { data: unknown; error: { message: string; code?: string } | null };

/** Resposta sem erro; devolve data. */
export async function must<T = { id: string }>(query: PromiseLike<Res>): Promise<T> {
  const { data, error } = await query;
  if (error) throw new Error(`${error.code ?? ""} ${error.message}`);
  return data as T;
}
export async function rows<T = Record<string, unknown>>(query: PromiseLike<Res>): Promise<T[]> {
  return (await must<T[] | null>(query)) ?? [];
}
/** Escrita permitida: precisa afetar ao menos uma linha (use .select()). */
export async function wrote<T = { id: string }>(query: PromiseLike<Res>): Promise<T> {
  const list = await rows<T>(query);
  ok(list.length > 0, "nenhuma linha gravada");
  return list[0];
}
/** Recusa por erro específico (código do Postgres e/ou trecho da mensagem do gatilho). */
export async function refused(query: PromiseLike<Res>, expected: { code?: string; msg?: string }) {
  const { error } = await query;
  ok(error, "a operação foi ACEITA");
  if (expected.code) ok(error.code === expected.code, `código ${error.code}: ${error.message}`);
  if (expected.msg) ok(error.message.includes(expected.msg), `mensagem inesperada: ${error.message}`);
}
export const rlsDenied = (q: PromiseLike<Res>) => refused(q, { code: "42501" });
export const raised = (q: PromiseLike<Res>, msg: string) => refused(q, { code: "P0001", msg });
/** UPDATE/DELETE barrado por RLS: zero linhas (ou 42501). O chamador confere o valor com o admin. */
export async function noRows(query: PromiseLike<Res>) {
  const { data, error } = await query;
  if (error) return ok(error.code === "42501", `erro inesperado ${error.code}: ${error.message}`);
  eq(Array.isArray(data) ? data.length : data, 0, "linhas afetadas (use .select())");
}
export async function count(db: SupabaseClient, table: string, filter: Record<string, string | string[]> = {}) {
  let q = db.from(table).select("*", { count: "exact", head: true });
  for (const [k, v] of Object.entries(filter)) q = Array.isArray(v) ? q.in(k, v) : q.eq(k, v);
  const { count: n, error, status } = await q;
  if (error) throw new Error(`${table}: HTTP ${status} ${error.code ?? ""} ${error.message}`);
  return n ?? 0;
}

// ---------- inventário ----------
export type Kind = "organization" | "workspace" | "user" | "storage" | "rate_bucket";

export async function register(runId: string, kind: Kind, ref: string) {
  const { error } = await admin.from("test_run_items")
    .upsert({ run_id: runId, kind, ref }, { onConflict: "run_id,kind,ref", ignoreDuplicates: true });
  if (error) throw new Error(`test_run_items: ${error.message}`);
}

export const emailFor = (runId: string, label: string) => `${runId}-${label}@example.invalid`;

export type User = { id: string; db: SupabaseClient };
const anonOptions = { auth: { persistSession: false, autoRefreshToken: false } };
export const anonClient = () => createClient(supabaseUrl(), publishableKey(), anonOptions);

/** Registra o ID antes de criar: uma queda no meio não deixa usuário sem inventário. */
export async function createUser(runId: string, label: string): Promise<User> {
  const id = randomUUID(), email = emailFor(runId, label), password = `${randomBytes(24).toString("base64url")}aA1!`;
  await register(runId, "user", id);
  const { data, error } = await admin.auth.admin.createUser({ id, email, password, email_confirm: true });
  if (error) throw new Error(`createUser ${label}: ${error.message}`);
  ok(data.user.id === id, "o Auth ignorou o ID informado");
  const db = anonClient();
  const signIn = await db.auth.signInWithPassword({ email, password });
  if (signIn.error) throw new Error(`login ${label}: ${signIn.error.message}`);
  return { id, db };
}

// ---------- proteção do workspace oficial ----------
export async function findGeobrindes() {
  const list = await rows<{ id: string; organization_id: string }>(
    admin.from("workspaces").select("id,organization_id").eq("slug", "geobrindes"));
  for (const w of list) { forbidInWrites(w.id); forbidInWrites(w.organization_id); }
  return list[0] ?? null;
}

// ---------- limpeza ----------
export const WORKSPACE_TABLES = [
  "partners", "memberships", "invites", "jobs", "companies", "contacts", "protected_accounts", "protection_exceptions",
  "funnel_stages", "event_sources", "source_runs", "events", "participations", "match_reviews", "opportunities", "activities",
  "tasks", "domains", "categories", "products", "landing_pages", "quote_requests", "attachments", "quotes", "quote_versions",
  "quote_version_costs", "proposal_links", "proposal_decisions", "art_versions", "production_orders", "production_events",
  "finance_entries", "reactivation_drafts", "connections", "conversations", "messages", "message_templates", "automations",
  "sequences", "webhook_events", "campaigns", "campaign_changes", "ad_metrics", "conversion_events", "import_batches",
  "past_orders", "ai_usage", "signals",
];
const BUCKETS = ["private-files", "catalog"];

async function listFiles(bucket: string, prefix: string): Promise<string[]> {
  const out: string[] = [];
  const { data, error } = await admin.storage.from(bucket).list(prefix, { limit: 1000 });
  if (error) throw new Error(`storage ${bucket}/${prefix}: ${error.message}`);
  for (const entry of data ?? []) {
    const path = `${prefix}/${entry.name}`;
    if (entry.id) out.push(path);
    else out.push(...await listFiles(bucket, path));
  }
  return out;
}

/** Apaga só o que o lote registrou. Pode ser repetida. Devolve os problemas encontrados. */
export async function cleanup(runId: string): Promise<string[]> {
  const problems: string[] = [];
  const attempt = async (what: string, fn: () => Promise<unknown>) => {
    try { await fn(); } catch (e) { problems.push(`${what}: ${e instanceof Error ? e.message : String(e)}`); }
  };
  const geo = await findGeobrindes();
  const items = await rows<{ kind: Kind; ref: string; removed_at: string | null }>(
    admin.from("test_run_items").select("kind,ref,removed_at").eq("run_id", runId));
  const of = (kind: Kind) => items.filter((i) => i.kind === kind).map((i) => i.ref);
  const orgs = of("organization"), workspaces = of("workspace"), users = of("user"), buckets = of("rate_bucket");
  if (geo) {
    ok(!workspaces.includes(geo.id) && !orgs.includes(geo.organization_id), "inventário cita o geobrindes: limpeza abortada");
  }
  const mark = (kind: Kind, refs: string[]) => refs.length
    ? must(admin.from("test_run_items").update({ removed_at: new Date().toISOString() })
      .eq("run_id", runId).eq("kind", kind).in("ref", refs))
    : Promise.resolve(null);

  // Arquivos: os registrados e os que o código gerou sob o prefixo dos workspaces do lote.
  const files = new Set(of("storage"));
  for (const bucket of BUCKETS) for (const ws of workspaces) {
    await attempt(`listar ${bucket}`, async () => { for (const p of await listFiles(bucket, ws)) files.add(`${bucket}:${p}`); });
  }

  console.log(`\n--- prévia da limpeza do lote ${runId} ---`);
  console.log(`organizações (${orgs.length}): ${orgs.join(", ")}`);
  console.log(`workspaces (${workspaces.length}): ${workspaces.join(", ")}`);
  console.log(`usuários (${users.length}): ${users.join(", ")}`);
  console.log(`arquivos (${files.size}): ${[...files].join(", ")}`);
  console.log(`buckets de limite (${buckets.length})`);
  if (workspaces.length) for (const table of WORKSPACE_TABLES) {
    await attempt(`contar ${table}`, async () => {
      const n = await count(admin, table, { workspace_id: workspaces });
      if (n) console.log(`  ${table}: ${n}`);
    });
  }

  if (workspaces.length) await attempt("cancelar jobs", () => must(admin.from("jobs").update({ status: "cancelled" })
    .in("workspace_id", workspaces).in("status", ["pending", "running"])));

  for (const bucket of BUCKETS) {
    const paths = [...files].filter((f) => f.startsWith(`${bucket}:`)).map((f) => f.slice(bucket.length + 1))
      .filter((p) => workspaces.includes(p.split("/")[0]));
    if (paths.length) await attempt(`apagar arquivos de ${bucket}`, async () => {
      const { error } = await admin.storage.from(bucket).remove(paths);
      if (error) throw new Error(error.message);
      await mark("storage", paths.map((p) => `${bucket}:${p}`));
    });
  }

  for (const org of orgs) await attempt(`organização ${org}`, async () => {
    const inside = await rows<{ id: string; slug: string }>(admin.from("workspaces").select("id,slug").eq("organization_id", org));
    ok(inside.every((w) => workspaces.includes(w.id) && w.slug.startsWith("e2e-")), "contém workspace fora do lote; não apagada");
    await must(admin.from("organizations").delete().eq("id", org));
    await mark("organization", [org]);
    await mark("workspace", inside.map((w) => w.id));
  });

  for (const id of users) await attempt(`usuário ${id}`, async () => {
    const { data, error } = await admin.auth.admin.getUserById(id);
    if (error && error.status !== 404) throw new Error(error.message);
    if (data?.user) {
      ok(data.user.email?.startsWith(`${runId}-`) && data.user.email.endsWith("@example.invalid"), "e-mail fora do lote; não apagado");
      const removed = await admin.auth.admin.deleteUser(id);
      if (removed.error) throw new Error(removed.error.message);
    }
    await mark("user", [id]);
  });

  for (const bucket of buckets) await attempt("limite de taxa", async () => {
    await must(admin.from("rate_limits").delete().eq("bucket", bucket));
    await mark("rate_bucket", [bucket]);
  });

  // ---------- conferência ----------
  console.log("\n--- resíduo após a limpeza ---");
  const residue = async (label: string, fn: () => Promise<number>) => attempt(`resíduo ${label}`, async () => {
    const n = await fn();
    console.log(`  ${label}: ${n}`);
    if (n) throw new Error(`${n} registro(s) restantes`);
  });
  if (workspaces.length) for (const table of WORKSPACE_TABLES) {
    await residue(table, () => count(admin, table, { workspace_id: workspaces }));
  }
  if (workspaces.length) await residue("workspaces", () => count(admin, "workspaces", { id: workspaces }));
  if (orgs.length) await residue("organizations", () => count(admin, "organizations", { id: orgs }));
  if (buckets.length) await residue("rate_limits", () => count(admin, "rate_limits", { bucket: buckets }));
  for (const bucket of BUCKETS) for (const ws of workspaces) {
    await residue(`storage ${bucket}/${ws}`, async () => (await listFiles(bucket, ws)).length);
  }
  await residue("usuários Auth", async () => {
    let n = 0;
    for (const id of users) if ((await admin.auth.admin.getUserById(id)).data.user) n++;
    return n;
  });
  if (workspaces.length) await attempt("audit_log", async () =>
    console.log(`  audit_log preservado: ${await count(admin, "audit_log", { workspace_id: workspaces })} linha(s)`));

  const after = await findGeobrindes();
  console.log(`  workspace geobrindes: ${after ? "presente" : "ausente"}`);
  if (geo && after?.id !== geo.id) problems.push("workspace geobrindes sumiu ou mudou");

  if (!problems.length) await attempt("fechar lote", () =>
    must(admin.from("test_runs").update({ closed_at: new Date().toISOString() }).eq("id", runId)));
  return problems;
}
