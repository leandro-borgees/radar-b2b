/** Execução de uma fonte: permissão, limite, robots.txt, busca, leitura e log em source_runs. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { ingest, type Stats } from "./ingest";
import { BlockedError, decodeBody, safeFetch, type Transport } from "./net";
import { parseSource, type SourceConfig } from "./parsers";
import { parseRobots } from "./robots";

export const COLLECTABLE = ["feed", "api", "public_list"] as const;

/** Busca respeitando robots.txt em cada salto. Login, CAPTCHA e bloqueios interrompem: nunca são contornados. */
export async function fetchAllowed(url: string, transport?: Transport) {
  const cache = new Map<string, ReturnType<typeof parseRobots>>();
  const beforeHop = async (hop: URL) => {
    let robots = cache.get(hop.origin);
    if (!robots) {
      const r = await safeFetch(`${hop.origin}/robots.txt`, { maxBytes: 500_000, timeoutMs: 10_000, transport });
      // 401/403 ou erro do servidor: sem permissão clara. Outros 4xx: não há robots.
      if (r.status === 401 || r.status === 403) throw new BlockedError(`robots.txt indisponível (HTTP ${r.status}).`);
      // Falha passageira: não coleta agora, tenta na próxima agenda.
      if (r.status === 429 || r.status >= 500) throw new Error(`robots.txt indisponível (HTTP ${r.status}).`);
      robots = parseRobots(r.status === 200 ? decodeBody(r.body) : "");
      cache.set(hop.origin, robots);
      // Crawl-delay entre o robots.txt e a página (teto de 10 s).
      if (robots.delay) await new Promise((done) => setTimeout(done, Math.min(robots!.delay!, 10) * 1000));
    }
    if (!robots.allows(hop.pathname + hop.search)) throw new BlockedError("O robots.txt do site não permite esta coleta.");
  };
  const res = await safeFetch(url, { beforeHop, transport });
  if ([401, 403, 407, 451].includes(res.status)) throw new BlockedError(`O site recusou o acesso (HTTP ${res.status}).`);
  if (res.status !== 200) throw new Error(`Resposta HTTP ${res.status}.`);
  return { url: res.url, text: decodeBody(res.body, String(res.headers["content-type"] ?? "")) };
}

export type RunResult = { status: "ok" | "error" | "skipped"; message: string; stats?: Stats };

/** db deve ser o cliente service_role (source_runs é escrita só pelo servidor). */
export async function runSource(db: SupabaseClient, workspaceId: string, sourceId: string, ownerId?: string): Promise<RunResult> {
  const { data: source, error } = await db.from("event_sources").select("*, workspaces(timezone, commercial_rules)")
    .eq("workspace_id", workspaceId).eq("id", sourceId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!source) return { status: "skipped", message: "Fonte não encontrada." };
  if (!source.collection_allowed || !source.url || !source.terms_url || !COLLECTABLE.includes(source.kind))
    return { status: "skipped", message: "Coleta automática desligada para esta fonte." };

  const limit = await db.rpc("hit_rate_limit", { p_bucket: `radar:src:${sourceId}`, p_max: 4, p_window_seconds: 3600 });
  if (limit.error) throw new Error(limit.error.message);
  if (limit.data !== true) return { status: "skipped", message: "Limite de execuções por hora desta fonte atingido." };

  const run = await db.from("source_runs").insert({ workspace_id: workspaceId, source_id: sourceId }).select("id").single();
  if (run.error) throw new Error(run.error.message);
  // Só uma coleta por vez (manual e agenda se cruzam). Vale a mais antiga; registro preso expira em 6 min.
  const active = await db.from("source_runs").select("id").eq("workspace_id", workspaceId).eq("source_id", sourceId)
    .eq("status", "running").gte("started_at", new Date(Date.now() - 360_000).toISOString())
    .order("started_at").order("id").limit(1);
  if (active.error) throw new Error(active.error.message);
  if (active.data?.[0] && active.data[0].id !== run.data.id) {
    await db.from("source_runs").delete().eq("workspace_id", workspaceId).eq("id", run.data.id);
    return { status: "skipped", message: "Já há uma coleta desta fonte em andamento. Aguarde alguns minutos." };
  }
  const finish = async (status: "ok" | "error", stats: object, message: string | null, patch: Record<string, unknown>) => {
    const now = new Date().toISOString();
    await db.from("source_runs").update({ status, stats, error: message, finished_at: now })
      .eq("workspace_id", workspaceId).eq("id", run.data.id);
    await db.from("event_sources").update({ last_run_at: now, last_error: message, ...patch })
      .eq("workspace_id", workspaceId).eq("id", sourceId);
  };
  const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

  // Falha do site fica registrada e espera a próxima agenda; só falha nossa (banco) volta à fila.
  let saving = false;
  try {
    const config = source.config as SourceConfig;
    const page = await fetchAllowed(source.url);
    const data = parseSource(source.kind, page.text, config, page.url);
    if (!data.events.length && !data.exhibitors.length) {
      if (/g-recaptcha|h-captcha|cf-challenge|type=["']password["']/i.test(page.text))
        throw new BlockedError("A página pede login ou CAPTCHA. Use o registro manual ou a importação.");
      throw new Error("Nenhum item encontrado: confira os seletores. Isso não indica ausência de participantes.");
    }
    const ws = source.workspaces as unknown as { timezone: string; commercial_rules: Record<string, unknown> };
    saving = true;
    const stats = await ingest({ db, workspaceId, sourceId, ownerId, timezone: ws.timezone, rules: ws.commercial_rules },
      data, config.event, source.kind === "public_list");
    const message = stats.errors ? `${stats.errors} item(ns) com erro: ${stats.first_error}` : null;
    await finish(message ? "error" : "ok", stats, message,
      { health: message ? "error" : "ok", next_run_at: inHours(source.frequency_hours) });
    return { status: message ? "error" : "ok", message: message ?? "Coleta concluída.", stats };
  } catch (e) {
    const message = (e instanceof Error ? e.message : String(e)).slice(0, 500);
    if (e instanceof BlockedError) {
      await finish("error", {}, message, { health: "disabled", next_run_at: null });
      return { status: "error", message };
    }
    const failures = await db.from("source_runs").select("status").eq("workspace_id", workspaceId).eq("source_id", sourceId)
      .order("started_at", { ascending: false }).limit(6);
    const previous = (failures.data ?? []).slice(1).findIndex((r) => r.status !== "error");
    const streak = 1 + (previous < 0 ? (failures.data ?? []).length - 1 : previous);
    await finish("error", {}, message, { health: "error", next_run_at: inHours(Math.min(168, 2 ** streak)) });
    if (saving) throw new Error(message);
    return { status: "error", message };
  }
}
