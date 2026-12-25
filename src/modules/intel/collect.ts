/** Coleta de uma fonte de sinais: permissão, limite, robots.txt, leitura e saúde. db = service_role. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { today } from "@/lib/format";
import { enqueue } from "@/lib/jobs";
import { fetchAllowed } from "@/modules/radar/collect";
import { BlockedError } from "@/modules/radar/net";
import { PNCP_KIND, pncpKey } from "@/modules/signals/pncp-jobs";
import { storeSignals } from "@/modules/signals/service";
import { extractCandidates, feedItems, type FeedConfig } from "./extract";

export type CollectResult = { status: "ok" | "error" | "skipped"; message: string };
type Get = (url: string) => Promise<{ url: string; text: string }>;

const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

export async function runSignalSource(db: SupabaseClient, workspaceId: string, sourceId: string,
  o: { manual?: boolean; get?: Get } = {}): Promise<CollectResult> {
  const { data: source, error } = await db.from("signal_sources")
    .select("id,kind,name,url,collection_allowed,enabled,frequency_hours,config")
    .eq("workspace_id", workspaceId).eq("id", sourceId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!source) return { status: "skipped", message: "Fonte não encontrada." };
  if (!source.collection_allowed) return { status: "skipped", message: "Marque que a coleta é permitida antes de coletar." };
  if (!o.manual && !source.enabled) return { status: "skipped", message: "Fonte desligada." };

  const limit = await db.rpc("hit_rate_limit", { p_bucket: `intel:src:${sourceId}`, p_max: 4, p_window_seconds: 3600 });
  if (limit.error) throw new Error(limit.error.message);
  if (limit.data !== true) return { status: "skipped", message: "Limite de execuções por hora desta fonte atingido." };

  const save = async (health: "ok" | "error" | "disabled", message: string | null, stats: object, next: string | null) => {
    const r = await db.from("signal_sources").update({ health, last_error: message, last_stats: stats,
      last_run_at: new Date().toISOString(), next_run_at: next }).eq("workspace_id", workspaceId).eq("id", sourceId);
    if (r.error) throw new Error(r.error.message);
  };

  if (source.kind === "pncp") {
    const ws = await db.from("workspaces").select("timezone").eq("id", workspaceId).single();
    if (ws.error) throw new Error(ws.error.message);
    const day = today(ws.data.timezone), run = `manual-${Date.now()}`;
    await enqueue(db, { workspaceId, kind: PNCP_KIND, payload: { day, step: 0, run }, dedupeKey: pncpKey(workspaceId, day, 0, run) });
    return { status: "ok", message: "Varredura do PNCP colocada na fila. O resultado aparece aqui quando o agendador rodar." };
  }
  if ((source.kind !== "rss" && source.kind !== "page") || !source.url)
    return { status: "skipped", message: "Este tipo de fonte não tem coleta automática." };

  try {
    const config = (source.config ?? {}) as FeedConfig;
    const page = await (o.get ?? fetchAllowed)(source.url);
    const items = feedItems(source.kind, page.text, page.url, config);
    if (!items.length) throw new Error("Nenhum item lido: confira o endereço e o seletor.");
    const found = extractCandidates(items, { name: source.name }, config);
    // Nome e tipo vieram de regra sobre o título: uma pessoa confere antes de aceitar.
    const saved = await storeSignals(db, workspaceId, found.candidates.map((c) => ({
      ...c, sourceId, confidence: 40, needsReview: "Extraído automaticamente do título: confira empresa e tipo.",
    })));
    const stats = { items: items.length, matched: found.matched, unnamed: found.unnamed, added: saved.added };
    await save("ok", null, stats, inHours(source.frequency_hours));
    return { status: "ok", message: `${items.length} item(ns) lido(s), ${saved.added} sinal(is) novo(s) para revisão.` };
  } catch (e) {
    const message = (e instanceof Error ? e.message : String(e)).slice(0, 500);
    // Bloqueio do site não se repete sozinho; falha passageira tenta na próxima agenda.
    if (e instanceof BlockedError) await save("disabled", message, {}, null);
    else await save("error", message, {}, inHours(Math.min(168, Math.max(2, source.frequency_hours))));
    return { status: "error", message };
  }
}
