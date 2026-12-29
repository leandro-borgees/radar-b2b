"use server";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { today } from "@/lib/format";
import type { Role } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import { checkConnection, getConnection } from "@/modules/ads/connections";
import { importFromApi, storeMetrics } from "@/modules/ads/import";
import { parseMetricsCsv } from "@/modules/ads/metrics";
import { type Channel } from "@/modules/ads/spec";

const OWNER: Role[] = ["owner"];
const EDITORS: Role[] = ["owner", "media"];
const field = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const asChannel = (v: string): Channel => (v === "instagram" ? "instagram" : "google_search");

const CONFIG_KEYS = ["loginCustomerId"];
const configFrom = (f: FormData) =>
  Object.fromEntries(CONFIG_KEYS.filter((k) => f.has(k)).map((k) => [k, field(f, k)]));
const CONNECTIONS = "/anuncios/conexoes";

export async function createConnection(f: FormData) {
  const ctx = await requireContext(OWNER);
  const provider = field(f, "provider") === "instagram_ads" ? "instagram_ads" : "google_ads";
  const account = field(f, "account").replace(/^act_/, "").replace(/\D/g, "");
  const name = field(f, "name");
  if (!account || !name) fail(CONNECTIONS, "Informe o nome e o ID numérico da conta de anúncios.");
  const { error } = await ctx.supabase.from("connections").insert({
    workspace_id: ctx.workspace.id, provider, external_account_id: account, display_name: name, config: configFrom(f),
  });
  if (error) fail(CONNECTIONS, error.code === "23505" ? "Essa conta de anúncios já está cadastrada." : error.message);
  done(CONNECTIONS, "Conta cadastrada. Agora autorize o acesso.");
}

export async function updateConnection(f: FormData) {
  const ctx = await requireContext(OWNER);
  const conn = await getConnection(adminClient(), ctx.workspace.id, field(f, "id"));
  if (!conn) fail(CONNECTIONS, "Conexão não encontrada.");
  const { error } = await ctx.supabase.from("connections").update({ config: { ...conn!.config, ...configFrom(f) } })
    .eq("workspace_id", ctx.workspace.id).eq("id", conn!.id);
  if (error) fail(CONNECTIONS, error.message);
  done(CONNECTIONS, "Configuração salva.");
}

export async function testConnection(f: FormData) {
  const ctx = await requireContext(OWNER);
  const admin = adminClient();
  const conn = await getConnection(admin, ctx.workspace.id, field(f, "id"));
  if (!conn) fail(CONNECTIONS, "Conexão não encontrada.");
  const status = await checkConnection(admin, conn!);
  if (status === "connected") done(CONNECTIONS, "Conexão verificada.");
  fail(CONNECTIONS, "Verificação falhou. Veja o detalhe na conta.");
}

export async function disconnect(f: FormData) {
  const ctx = await requireContext(OWNER);
  const admin = adminClient();
  const conn = await getConnection(admin, ctx.workspace.id, field(f, "id"));
  if (!conn) fail(CONNECTIONS, "Conexão não encontrada.");
  const removed = await admin.from("connection_secrets").delete().eq("connection_id", conn!.id);
  if (removed.error) fail(CONNECTIONS, removed.error.message);
  const { error } = await ctx.supabase.from("connections").update({ status: "disabled", last_error: null })
    .eq("workspace_id", ctx.workspace.id).eq("id", conn!.id);
  if (error) fail(CONNECTIONS, error.message);
  done(CONNECTIONS, "Conta desativada e token apagado.");
}

const METRICS = "/anuncios/metricas";

export async function importApi(f: FormData) {
  const ctx = await requireContext(EDITORS);
  let summary = "", problem = "";
  try {
    const r = await importFromApi(adminClient(), ctx.workspace.id, field(f, "connection"), field(f, "since"), field(f, "until"));
    summary = `${r.written} linhas gravadas.` +
      (r.excluded ? ` ${r.excluded} linhas fora do Instagram ignoradas.` : "") +
      (r.divergences.length ? ` Divergências: ${r.divergences.slice(0, 3).join("; ")}.` : "");
  } catch (e) {
    problem = message(e);
  }
  if (problem) fail(METRICS, problem);
  done(METRICS, summary);
}

export async function importCsv(f: FormData) {
  const ctx = await requireContext(EDITORS);
  const file = f.get("file");
  if (!(file instanceof File) || !file.size || file.size > 2_000_000) fail(METRICS, "Envie um CSV de até 2 MB.");
  const currency = field(f, "currency").toUpperCase() || "BRL";
  if (!/^[A-Z]{3}$/.test(currency)) fail(METRICS, "Moeda inválida.");
  const timezone = field(f, "timezone") || ctx.workspace.timezone;
  try { today(timezone); } catch { fail(METRICS, "Fuso inválido."); }
  const parsed = parseMetricsCsv(await (file as File).text(), { channel: asChannel(field(f, "channel")), currency, timezone });
  if (parsed.errors.length) fail(METRICS, `Nada foi importado. ${parsed.errors.slice(0, 5).join(" ")}`);
  let summary = "", problem = "";
  try {
    const r = await storeMetrics(ctx.supabase, ctx.workspace.id, parsed.rows);
    summary = `${r.written} linhas importadas.` + (r.skipped ? ` ${r.skipped} ignoradas: o dia já veio da API.` : "");
  } catch (e) {
    problem = message(e);
  }
  if (problem) fail(METRICS, problem);
  done(METRICS, summary);
}
