/**
 * Motor de pesquisa: pedido -> pesquisa -> dedupe -> sinais revisáveis, com registro em research_runs.
 * Sem a migração 0021 a pesquisa paga é bloqueada. A cota atômica fica em ./quota (SearchDeps.quota).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadCandidates } from "@/modules/radar/ingest";
import { matchCompany, normalizeName } from "@/modules/radar/match";
import { fetchAll } from "@/modules/reports/fetch";
import { searchSignals, type FoundItem, type SearchDeps } from "@/modules/signals/ai-search";
import { storeSignals } from "@/modules/signals/service";
import { dedupeKey } from "@/modules/signals/signal";
import { DAILY_LIMIT, missingTable, NO_RUNS_TABLE } from "./quota";
import { sameUrl, type Trace } from "./web-search";

export { DAILY_LIMIT, missingTable };
export const REVIEW_NOTE = "Encontrado por pesquisa da IA: conferir a fonte antes de aceitar.";
export const NO_HISTORY = "Histórico de pesquisas indisponível (migração 0021 não aplicada). Pesquisa paga bloqueada.";

export type Icp = { icp?: string | null; segments?: string[] | null; regions?: string[] | null; priority_zones?: string[] | null };

/** Pedidos de pesquisa a partir dos objetivos e do cliente ideal. Sem segmento nem região, nada é sugerido. */
export function suggestQueries(s: Icp, max = 6) {
  const segments = s.segments?.filter(Boolean) ?? [];
  const places = [...(s.priority_zones ?? []), ...(s.regions ?? [])].filter(Boolean);
  if (!segments.length && !places.length) return [];
  const place = places[0] ?? "Grande São Paulo";
  const occasions = ["inaugurações e novas unidades", "eventos e feiras com expositores confirmados", "aniversários e campanhas de empresas",
    "expansões e contratações em volume"];
  const who = segments.length ? segments : ["empresas"];
  return Array.from({ length: Math.min(max, who.length * occasions.length) }, (_, i) =>
    `${occasions[i % occasions.length]} de ${who[i % who.length]} em ${places[i % places.length] ?? place} nos próximos 90 dias`);
}

export type ResearchDeps = {
  db: SupabaseClient; workspaceId: string; userId: string | null; today: string;
  search: SearchDeps; profile?: string; dailyLimit?: number;
  /** true = novos itens entram como sinais "para revisão". */
  autoSave?: boolean;
  /**
   * Regras extras de classificação usadas pelo agente de prospecção (base de conhecimento comercial),
   * nunca pela busca inteligente da tela.
   */
  extraGuidance?: string;
  /**
   * Validação programática (não só instrução de prompt) antes de salvar: ex. marcar resultado fora do
   * domínio pedido por uma consulta site:<domínio> como busca complementar, sem depender só da IA
   * ter seguido a instrução (pedido do dono, 03/01/2027).
   */
  tagItem?: (item: FoundItem) => FoundItem;
};
export type ResearchResult =
  | { error: string }
  | { items: FoundItem[]; notice?: string; runId: string | null; added: number; duplicates: number };

export async function runResearch(deps: ResearchDeps, request: string): Promise<ResearchResult> {
  const { db, workspaceId } = deps;
  const query = request.trim().slice(0, 500);
  const since = await db.from("research_runs").select("id", { count: "exact" })
    .eq("workspace_id", workspaceId).gte("created_at", `${deps.today}T00:00:00-03:00`).limit(1);
  if (since.error) {
    if (!missingTable(since.error)) throw new Error(since.error.message);
    return { error: NO_RUNS_TABLE };
  }
  if ((since.count ?? 0) >= (deps.dailyLimit ?? DAILY_LIMIT)) {
    return { error: "Cota diária de pesquisas atingida. Tente amanhã." };
  }

  const result = await searchSignals(deps.search, query, deps.today, deps.profile, deps.extraGuidance ?? "");
  // Sem chamada à API (sem chave, pedido curto) não há o que registrar.
  const trace = result.trace;
  const log = async (patch: Record<string, unknown>) => {
    // Sem busca nem tokens não houve cobrança: nada a registrar.
    if (!trace) return null;
    const { data, error } = await db.from("research_runs").insert({
      workspace_id: workspaceId, request: query, created_by: deps.userId, provider: trace.provider, model: trace.model,
      queries: trace.queries, searches: trace.searches, tokens: trace.inputTokens + trace.outputTokens,
      cost_micros: trace.costMicros, ...patch,
    }).select("id").single();
    if (error) {
      console.error(error.message);
      return null;
    }
    return data.id as string;
  };

  if ("error" in result) {
    await log({ status: "error", error: result.error, results: logged(trace, []) });
    return { error: result.error };
  }

  const monthStart = `${deps.today.slice(0, 7)}-01`;
  const { fresh: deduped, duplicates } = await unknown(db, workspaceId, result.items, monthStart);
  const fresh = deps.tagItem ? deduped.map(deps.tagItem) : deduped;
  const added = deps.autoSave && fresh.length ? await saveFoundItems(db, workspaceId, fresh) : 0;
  const runId = await log({ status: "done", results: logged(trace, fresh), found: result.items.length, duplicates, added });
  const notice = [result.notice, duplicates && `${duplicates} já registrado(s) antes, não repetido(s).`]
    .filter(Boolean).join(" ");
  return { items: fresh, notice: notice || undefined, runId, added, duplicates };
}

export const saveFoundItems = async (db: SupabaseClient, workspaceId: string, items: FoundItem[]) =>
  (await storeSignals(db, workspaceId, items.map((c) => ({ ...c, needsReview: REVIEW_NOTE })))).added;

const logged = (trace: Trace | undefined, items: FoundItem[]) => (trace?.hits ?? []).slice(0, 40).map((h) => ({
  ...h, companies: items.filter((c) => c.sourceUrl === h.url).map((c) => c.companyName),
}));

/** Tira o que já virou sinal (mesma chave, ou mesma empresa na mesma página) e marca empresa já cadastrada. */
async function unknown(db: SupabaseClient, workspaceId: string, items: FoundItem[], monthStart: string) {
  if (!items.length) return { fresh: [] as FoundItem[], duplicates: 0 };
  const read = async (column: string, values: string[]) => {
    const { data, error } = await db.from("signals").select("company_name,source_url,dedupe_key")
      .eq("workspace_id", workspaceId).in(column, values);
    if (error) throw new Error(error.message);
    return data as { company_name: string; source_url: string | null; dedupe_key: string }[];
  };
  const [byKey, byUrl] = await Promise.all([
    read("dedupe_key", items.map(dedupeKey)),
    read("source_url", items.flatMap((c) => (c.sourceUrl ? [c.sourceUrl] : []))),
  ]);
  const keys = new Set(byKey.map((s) => s.dedupe_key));
  const pages = new Set(byUrl.map((s) => `${normalizeName(s.company_name)}|${sameUrl(s.source_url ?? "")}`));
  // Suprime pelo mês sem exceção para status: sinal já descartado também não deve reaparecer no mesmo mês.
  const sameMonth = await fetchAll<{ company_name: string }>((a, b) => db.from("signals").select("company_name")
    .eq("workspace_id", workspaceId).gte("collected_at", `${monthStart}T00:00:00`).order("company_name").range(a, b) as never);
  const suppressed = new Set(sameMonth.map((s) => normalizeName(s.company_name)));
  const companies = await loadCandidates({ db, workspaceId, timezone: "", rules: {} });
  const fresh = items.filter((c) => !keys.has(dedupeKey(c)) && !pages.has(`${normalizeName(c.companyName)}|${sameUrl(c.sourceUrl ?? "")}`)
      && !suppressed.has(normalizeName(c.companyName)))
    .map((c) => ({ ...c, inCrm: matchCompany({ company: c.companyName }, companies).kind !== "new" }));
  return { fresh, duplicates: items.length - fresh.length };
}
