/**
 * Gargalos de margem, preço, follow-up, landing pages e tráfego pago nos últimos 90 dias (preço: entradas de
 * 12 meses). Só registros reais, com amostra mínima; sem registro, "não informado". É hipótese, não causa.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Role } from "@/lib/roles";
import { FUNNEL, loadFunnel } from "@/modules/ads/funnel";
import { loadEmailSettings } from "@/modules/cadence/settings";
import { isBusinessDay } from "@/modules/scoring/sla";
import { MIN_SAMPLE, wilson } from "@/modules/learning/stats";
import { addDays } from "@/modules/reactivation/queue";
import { journeys, loadFunnelEvents } from "./events";
import { chunks, fetchAll } from "./fetch";
import { localDay } from "./metrics";
import { loadExclusions, missingTable } from "./sales";

/** Acima destas parcelas (no limite inferior do intervalo de 95%) vira hipótese de gargalo. */
export const BOTTLENECK = { belowFloor: 0.2, priceLoss: 0.3, lateFollowup: 0.2, lateQuote: 0.2 };
/** Dias úteis da qualificação até a primeira proposta publicada; acima disso é demora de cotação. */
export const QUOTE_BUSINESS_DAYS = 2;

export type AreaState = "bottleneck" | "no_signal" | "small_sample" | "not_informed";
export type Area = { area: "margin" | "price" | "quote_time" | "followup" | "landing" | "traffic"; label: string; state: AreaState; n: number; note: string };

const pct = (v: number) => `${(v * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`;

function share(area: Area["area"], label: string, hits: number, n: number, limit: number, what: string, none: string): Area {
  if (!n) return { area, label, n, state: "not_informed", note: `Não informado: ${none}.` };
  const counted = `${hits} de ${n} ${what} (${pct(hits / n)})`;
  if (n < MIN_SAMPLE) return { area, label, n, state: "small_sample", note: `${counted}. Amostra mínima: ${MIN_SAMPLE}.` };
  const bad = wilson(hits, n)![0] > limit;
  return { area, label, n, state: bad ? "bottleneck" : "no_signal",
    note: `${counted}; referência de ${pct(limit)}.${bad ? " Hipótese a investigar: os dados mostram onde, não a causa." : ""}` };
}

type Ctx = { db: SupabaseClient; ws: string; role: Role; timezone: string; from: string; today: string; excluded: Set<string> };

async function margin({ db, ws, from, excluded }: Ctx) {
  const space = await db.from("workspaces").select("commercial_rules").eq("id", ws).maybeSingle();
  const base = Number((space.data as { commercial_rules?: { min_margin_bps?: number } } | null)?.commercial_rules?.min_margin_bps ?? 0);
  const published = await fetchAll<{ id: string; quote_id: string; version: number }>((a, b) => db.from("quote_versions")
    .select("id,quote_id,version").eq("workspace_id", ws).gte("published_at", `${from}T00:00:00Z`).order("id").range(a, b));
  const latest = new Map<string, { id: string; version: number }>();
  for (const v of published) if (v.version > (latest.get(v.quote_id)?.version ?? 0)) latest.set(v.quote_id, v);
  for (const ids of chunks([...latest.keys()])) {
    for (const q of await fetchAll<{ id: string; opportunity_id: string }>((a, b) => db.from("quotes").select("id,opportunity_id")
      .eq("workspace_id", ws).in("id", ids).order("id").range(a, b))) if (excluded.has(q.opportunity_id)) latest.delete(q.id);
  }
  type Cost = { quote_version_id: string; margin_bps: number; min_margin_bps?: number | null; floor_bps?: number | null; pending_costs?: string[] | null };
  let n = 0, below = 0;
  for (const ids of chunks([...latest.values()].map((v) => v.id))) {
    // `*`: as colunas de piso e custo pendente dependem de migração.
    for (const c of await fetchAll<Cost>((a, b) => db.from("quote_version_costs").select("*").eq("workspace_id", ws)
      .in("quote_version_id", ids).order("quote_version_id").range(a, b))) {
      const floor = c.floor_bps || c.min_margin_bps || base;
      // Custo desconhecido ou piso não configurado: fora da conta, não vale zero.
      // Nulo = linha anterior à 0031: não se sabe se o custo está completo.
      if (!c.pending_costs || c.pending_costs.length || !floor) continue;
      n++;
      if (c.margin_bps < floor) below++;
    }
  }
  return share("margin", "Margem", below, n, BOTTLENECK.belowFloor, "propostas com custo completo abaixo do piso de margem",
    "nenhuma proposta publicada com custo completo e piso de margem");
}

async function price({ db, ws, timezone, today }: Ctx) {
  const events = await loadFunnelEvents(db, ws, { from: addDays(today, -365), to: today, timezone });
  const losses = events.filter((e) => e.stage === "lost" && !e.excluded && !e.superseded && e.reason);
  return share("price", "Preço", losses.filter((e) => e.reason === "Preço").length, losses.length, BOTTLENECK.priceLoss,
    "perdas com motivo registrado por preço", "nenhuma perda com motivo registrado");
}

/** Só quem já passou do prazo, ou já recebeu a proposta, entra na conta. Quem ainda está no prazo fica fora. */
async function quoteTime({ db, ws, timezone, today, from }: Ctx) {
  const events = await loadFunnelEvents(db, ws, { from: addDays(today, -365), to: today, timezone });
  const { calendar } = await loadEmailSettings(db, ws);
  const businessDays = (start: string, end: string) => {
    let n = 0;
    for (let day = addDays(start, 1); day <= end && n <= QUOTE_BUSINESS_DAYS; day = addDays(day, 1)) if (isBusinessDay(day, calendar)) n++;
    return n;
  };
  let n = 0, late = 0;
  for (const j of journeys(events)) {
    if (!j.qualified) continue;
    const start = localDay(j.qualified, timezone);
    // Proposta registrada antes da qualificação não mede demora; perda sem proposta também fica fora.
    if (start < from || (j.proposal && j.proposal < j.qualified) || (!j.proposal && ("lost" in j || "order" in j))) continue;
    const over = businessDays(start, j.proposal ? localDay(j.proposal, timezone) : today) > QUOTE_BUSINESS_DAYS;
    if (!j.proposal && !over) continue;
    n++;
    if (over) late++;
  }
  return share("quote_time", "Demora de cotação", late, n, BOTTLENECK.lateQuote,
    `oportunidades qualificadas com mais de ${QUOTE_BUSINESS_DAYS} dias úteis até a primeira proposta`,
    "nenhuma oportunidade qualificada com prazo de cotação vencido ou proposta publicada");
}

async function followup({ db, ws, from, excluded }: Ctx, now: Date) {
  const tasks = (await fetchAll<{ dedupe_key: string | null; opportunity_id: string | null; due_at: string | null; done_at: string | null }>((a, b) => db.from("tasks")
    .select("dedupe_key,opportunity_id,due_at,done_at").eq("workspace_id", ws).gte("due_at", `${from}T00:00:00Z`).lt("due_at", now.toISOString())
    .order("id").range(a, b)))
    // Lembrete de agenda não é follow-up.
    .filter((t) => t.opportunity_id && !excluded.has(t.opportunity_id) && !t.dedupe_key?.startsWith("calendar:"));
  // Um dia de tolerância: tarefa feita no mesmo dia não é atraso.
  const late = tasks.filter((t) => (t.done_at ? Date.parse(t.done_at) : now.getTime()) - Date.parse(t.due_at!) > 86_400_000);
  return share("followup", "Follow-up", late.length, tasks.length, BOTTLENECK.lateFollowup,
    "tarefas de oportunidade feitas com mais de um dia de atraso ou ainda abertas",
    "nenhuma tarefa de oportunidade com prazo vencido no período");
}

async function landing({ db, ws, from }: Ctx): Promise<Area> {
  const base = { area: "landing" as const, label: "Landing pages" };
  const events = await fetchAll<{ page_id: string; visitor: string; kind: string }>((a, b) => db.from("landing_events")
    .select("page_id,visitor,kind").eq("workspace_id", ws).gte("created_at", `${from}T00:00:00Z`).order("id").range(a, b));
  const key = (e: { page_id: string; visitor: string }) => `${e.page_id}:${e.visitor}`;
  const views = new Set(events.filter((e) => e.kind === "view").map(key));
  const leads = new Set(events.filter((e) => e.kind === "lead" && views.has(key(e))).map(key));
  const n = views.size;
  if (!n) return { ...base, n, state: "not_informed", note: "Não informado: nenhuma visita registrada." };
  const counted = `${leads.size} lead(s) em ${n} visitante(s) (${pct(leads.size / n)})`;
  if (n < FUNNEL.clicks) return { ...base, n, state: "small_sample", note: `${counted}. Amostra mínima: ${FUNNEL.clicks}.` };
  const bad = leads.size / n < FUNNEL.leadRate;
  return { ...base, n, state: bad ? "bottleneck" : "no_signal",
    note: `${counted}; referência de ${pct(FUNNEL.leadRate)}.${bad ? " Hipótese a investigar: a página ou o formulário não convertem." : ""}` };
}

/** Mesmas regras do funil por campanha dos anúncios. */
async function traffic({ db, ws, role, timezone, from, today }: Ctx, now: Date): Promise<Area> {
  const base = { area: "traffic" as const, label: "Tráfego pago" };
  const funnel = await loadFunnel(db, ws, role, { from, to: today }, timezone, "first", now);
  const measured = funnel.rows.filter((r) => r.impressions !== null);
  if (!funnel.can.media || !measured.length) return { ...base, n: 0, state: "not_informed", note: "Não informado: sem métricas de anúncio no período." };
  const n = measured.reduce((t, r) => t + r.impressions!, 0);
  const problems = measured.flatMap((r) => r.diagnoses.filter((d) => d.kind === "ctr" || d.kind === "tracking" || d.kind === "margin")
    .map((d) => `${r.campaign}: ${d.title}`));
  if (problems.length) return { ...base, n, state: "bottleneck", note: `Hipótese a investigar. ${problems.slice(0, 3).join("; ")}.` };
  if (!measured.some((r) => r.impressions! >= FUNNEL.impressions)) {
    return { ...base, n, state: "small_sample", note: `${n} impressões; mínimo de ${FUNNEL.impressions} por campanha.` };
  }
  return { ...base, n, state: "no_signal", note: `${measured.length} campanha(s), ${n} impressões, sem alerta de clique, rastreamento ou margem.` };
}

export async function areaBottlenecks(db: SupabaseClient, ws: string, role: Role, timezone: string, now = new Date()): Promise<Area[]> {
  const today = localDay(now.toISOString(), timezone);
  const { ids } = await loadExclusions(db, ws);
  const ctx: Ctx = { db, ws, role, timezone, today, from: addDays(today, -89), excluded: new Set(ids.keys()) };
  const run = async (area: Area["area"], label: string, f: () => Promise<Area>): Promise<Area> => {
    try {
      return await f();
    } catch (e) {
      // Migração ainda não aplicada vale como sem dado; outro erro sobe.
      if (!missingTable(e as { message: string })) throw e;
      return { area, label, n: 0, state: "not_informed", note: "Não informado: registro indisponível neste banco." };
    }
  };
  return Promise.all([
    run("margin", "Margem", () => margin(ctx)),
    run("price", "Preço", () => price(ctx)),
    run("quote_time", "Demora de cotação", () => quoteTime(ctx)),
    run("followup", "Follow-up", () => followup(ctx, now)),
    run("landing", "Landing pages", () => landing(ctx)),
    run("traffic", "Tráfego pago", () => traffic(ctx, now)),
  ]);
}
