/** Revisão semanal: o previsto guardado no primeiro briefing da semana contra os pedidos de fato fechados. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { today } from "@/lib/format";
import { loadEmailSettings } from "@/modules/cadence/settings";
import { EXPERIMENT_COLS, measureExperiment, type Experiment } from "@/modules/learning/experiments";
import { addDays } from "@/modules/reactivation/queue";
import { goalStatus } from "@/modules/reports/goal";
import { zonedToIso } from "@/modules/crm/util";
import { chunks, fetchAll } from "@/modules/reports/fetch";
import { loadSales, missingTable } from "@/modules/reports/sales";
import { isBusinessDay } from "@/modules/scoring/sla";
import { CHANNEL_LABEL } from "@/modules/agents/plan";
import { suggestions as processHints, type ProcessSpec } from "@/modules/processes/contract";
import { processMetrics, type ProcessRow } from "@/modules/processes/runs";
import { saveBriefing, type BriefingContent } from "./briefing";
import { outcomes } from "./decisions";

export type Review = {
  from: string; to: string;
  /**
   * Ritmo necessário para bater a meta (não é previsão de vendas), do primeiro briefing da semana; o realizado
   * conta a partir do mesmo dia. null = nenhum briefing guardado; nada é recalculado depois.
   */
  requiredCents: number | null; requiredFrom: string | null;
  /** Previsão base do mês naquele briefing, quando havia. */
  monthForecastCents: number | null;
  actualCents: number; orders: number;
  byOrigin: { label: string; cents: number; orders: number }[];
  items: { planned: number; approved: number; rejected: number; done: number; won: number };
  bottlenecks: string[];
  /** Ausentes em revisões gravadas antes destes campos. */
  suggestions?: { text: string; href: string }[];
  experiments?: { name: string; hypothesis: string; measure: string }[];
};

export type MonthlyClose = {
  from: string; to: string;
  /** null = meta não configurada. */
  targetCents: number | null;
  actualCents: number; orders: number; ordersWithoutValue: number; cancelledOrders: number; excludedOrders: number;
  /** Previsão base guardada no primeiro briefing do mês que a tinha; null = não informada. */
  forecastCents: number | null; forecastFrom: string | null;
  byOrigin: { label: string; cents: number; orders: number }[];
  /** Só pedidos com custo registrado; null quando nenhum tem. */
  marginCents: number | null; withoutCost: number;
  limitations: string[];
};

async function originsOf(db: SupabaseClient, ws: string, orders: { id: string; netCents: number | null }[]) {
  const origins = new Map<string, string>();
  for (const part of chunks(orders.map((o) => o.id)))
    for (const r of await fetchAll<{ id: string; attributed_origin: { channel?: string } | null }>((a, b) => db.from("opportunities")
      .select("id,attributed_origin").eq("workspace_id", ws).in("id", part).order("id").range(a, b)))
      origins.set(r.id, r.attributed_origin?.channel || "unknown");
  return [...Map.groupBy(orders, (o) => origins.get(o.id) ?? "unknown")]
    .map(([k, list]) => ({ label: CHANNEL_LABEL[k] ?? k, orders: list.length, cents: list.reduce((t, o) => t + (o.netCents ?? 0), 0) }))
    .sort((a, b) => b.cents - a.cents);
}

/** Pedidos com algum custo declarado como pendente na versão aprovada: a margem deles não é conhecida. */
async function pendingCost(db: SupabaseClient, ws: string, ids: string[]) {
  const quotes: { id: string; opportunity_id: string }[] = [];
  for (const part of chunks(ids))
    quotes.push(...await fetchAll<{ id: string; opportunity_id: string }>((a, b) => db.from("quotes").select("id,opportunity_id")
      .eq("workspace_id", ws).in("opportunity_id", part).order("id").range(a, b)));
  const latest = new Map<string, { id: string; version: number }>();
  for (const part of chunks(quotes.map((q) => q.id)))
    for (const v of await fetchAll<{ id: string; quote_id: string; version: number }>((a, b) => db.from("quote_versions")
      .select("id,quote_id,version").eq("workspace_id", ws).eq("status", "approved").in("quote_id", part).order("id").range(a, b)))
      if (v.version > (latest.get(v.quote_id)?.version ?? 0)) latest.set(v.quote_id, v);
  const open = new Set<string>();
  for (const part of chunks([...latest.values()].map((v) => v.id)))
    for (const c of await fetchAll<{ quote_version_id: string; pending_costs?: string[] | null }>((a, b) => db.from("quote_version_costs")
      .select("*").eq("workspace_id", ws).in("quote_version_id", part).order("quote_version_id").range(a, b)))
      if (c.pending_costs?.length) open.add(c.quote_version_id);
  return new Set(quotes.filter((q) => open.has(latest.get(q.id)?.id ?? "")).map((q) => q.opportunity_id));
}

/** Mês anterior ao de `day`. */
export function previousMonth(day: string) {
  const to = addDays(`${day.slice(0, 7)}-01`, -1);
  return { from: `${to.slice(0, 7)}-01`, to };
}

/** Fechamento do mês anterior, pelos mesmos pedidos válidos da meta. Null sem a migração 0044. */
export async function monthlyClose(db: SupabaseClient, ws: string, now = new Date()) {
  const space = await db.from("workspaces").select("timezone").eq("id", ws).single();
  if (space.error) throw new Error(space.error.message);
  const timezone = space.data.timezone as string;
  const { from, to } = previousMonth(today(timezone, now));
  const g = await goalStatus(db, ws, new Date(zonedToIso(`${to}T23:59`, timezone)!));
  const sales = await loadSales(db, ws, g.orderList.map((o) => o.id));
  const pending = await pendingCost(db, ws, [...sales.keys()]);
  const costed = [...sales.values()].filter((s) => s.costCents !== null && !pending.has(s.opportunityId));

  const stored = await db.from("director_briefings").select("content").eq("workspace_id", ws).eq("kind", "daily")
    .gte("period_start", from).lte("period_start", to).order("period_start").limit(31);
  if (stored.error && !missingTable(stored.error)) throw new Error(stored.error.message);
  const first = (stored.data ?? []).map((r) => r.content as BriefingContent)
    .map((c) => ({ day: c.day, goal: c.baseline ?? c.goal })).find((c) => c.goal?.forecastCents != null);

  const close: MonthlyClose = {
    from, to, targetCents: g.targetSource === "default" ? null : g.targetCents,
    actualCents: g.closedCents, orders: g.orders, ordersWithoutValue: g.ordersWithoutValue,
    cancelledOrders: g.cancelledOrders, excludedOrders: g.excludedOrders,
    forecastCents: first?.goal!.forecastCents ?? null, forecastFrom: first?.day ?? null,
    byOrigin: await originsOf(db, ws, g.orderList),
    marginCents: costed.length ? costed.reduce((t, s) => t + s.netCents - s.costCents!, 0) : null,
    withoutCost: g.orders - costed.length,
    limitations: g.dataQuality,
  };
  const content: BriefingContent = {
    day: from, generatedAt: now.toISOString(), timezone, goal: null, counts: {}, risks: [], freshness: [], limitations: [], omitted: 0, close,
  };
  return await saveBriefing(db, ws, "monthly", from, content) ? close : null;
}

/** Melhorias dos processos ligados, sempre com os números das execuções. Sem as tabelas, nada. */
async function processSuggestions(db: SupabaseClient, ws: string) {
  const found = await db.from("processes").select("id,slug,state,manual_minutes,intervention_minutes,hourly_cost_cents").eq("workspace_id", ws).neq("state", "off").limit(50);
  if (found.error) {
    if (missingTable(found.error)) return [];
    throw new Error(found.error.message);
  }
  const out: { text: string; href: string }[] = [];
  for (const p of found.data as unknown as ProcessRow[]) {
    const m = await processMetrics(db, ws, p);
    // Falta de referência manual não é melhoria do processo: fica na tela dele.
    const hints = processHints(m, true);
    if (!hints.length) continue;
    const version = await db.from("process_versions").select("content").eq("workspace_id", ws).eq("process_id", p.id).eq("status", "published").maybeSingle();
    if (version.error) throw new Error(version.error.message);
    const name = (version.data?.content as ProcessSpec | undefined)?.name ?? p.slug;
    for (const h of hints) out.push({ text: `${name}: ${h} (${m.failed} falha(s) e ${m.interventions} intervenção(ões) em ${m.runs} execução(ões))`, href: `/processos/${p.id}` });
  }
  return out;
}

/** Semana (segunda a domingo) anterior à de `day`. */
export function previousWeek(day: string) {
  const monday = addDays(day, -((new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7));
  return { from: addDays(monday, -7), to: addDays(monday, -1) };
}

export async function weeklyReview(db: SupabaseClient, ws: string, now = new Date()) {
  const space = await db.from("workspaces").select("timezone").eq("id", ws).single();
  if (space.error) throw new Error(space.error.message);
  const timezone = space.data.timezone as string;
  const { from, to } = previousWeek(today(timezone, now));

  // goalStatus cobre um mês por vez: semana na virada do mês lê os dois.
  const ends = [...new Set([from.slice(0, 7), to.slice(0, 7)])].map((m) => (m === to.slice(0, 7) ? to : addDays(`${to.slice(0, 7)}-01`, -1)));
  const orders: { id: string; day: string; netCents: number | null }[] = [];
  let bottlenecks: string[] = [];
  let samples: { stage: string; recent: [number, number]; baseline: [number, number] }[] = [];
  for (const end of ends) {
    const g = await goalStatus(db, ws, new Date(`${end}T23:00:00-03:00`));
    orders.push(...g.orderList.filter((o) => o.day >= from && o.day <= to));
    bottlenecks = g.bottlenecks.map((b) => b.stage);
    samples = g.stageSamples;
  }
  const stored = await db.from("director_briefings").select("period_start,content").eq("workspace_id", ws).eq("kind", "daily")
    .gte("period_start", from).lte("period_start", to).order("period_start").limit(7);
  if (stored.error && !missingTable(stored.error)) throw new Error(stored.error.message);
  const first = (stored.data ?? []).map((r) => r.content as BriefingContent)
    .map((c) => ({ day: c.day, goal: c.baseline ?? c.goal })).find((c) => c.goal?.requiredPerDayCents != null);
  const { calendar } = await loadEmailSettings(db, ws);
  let workDays = 0;
  if (first) for (let d = first.day; d <= to; d = addDays(d, 1)) if (isBusinessDay(d, calendar)) workDays++;

  // Previsto e realizado na mesma janela.
  const counted = orders.filter((o) => !first || o.day >= first.day);
  const byOrigin = await originsOf(db, ws, counted);

  const rows = await db.from("director_items").select("id,key,day,status,opportunity_id,agent_task_id,crm_task_id,skill_task_id")
    .eq("workspace_id", ws).gte("day", from).lte("day", to).order("day").limit(1000);
  if (rows.error && !missingTable(rows.error)) throw new Error(rows.error.message);
  const items = (rows.data ?? []) as { id: string; key: string; day: string; status: string; opportunity_id: string | null; agent_task_id: string | null; crm_task_id: string | null; skill_task_id: string | null }[];
  const real = await outcomes(db, ws, items, new Date(`${to}T23:59:59-03:00`));
  // O mesmo item pode aparecer em vários dias: conta uma vez.
  const count = (keep: (i: (typeof items)[number]) => boolean) => new Set(items.filter(keep).map((i) => i.key)).size;

  const review: Review = {
    from, to,
    requiredCents: first ? first.goal!.requiredPerDayCents! * workDays : null, requiredFrom: first?.day ?? null,
    monthForecastCents: first?.goal!.forecastCents ?? null,
    actualCents: counted.reduce((t, o) => t + (o.netCents ?? 0), 0), orders: counted.length, byOrigin,
    items: {
      planned: count(() => true), approved: count((i) => i.status === "approved" || i.status === "taken_over"),
      rejected: count((i) => i.status === "rejected"), done: count((i) => ["tarefa concluída", "contato registrado", "pedido fechado"].includes(real.get(i.id) ?? "")),
      won: count((i) => real.get(i.id) === "pedido fechado"),
    },
    bottlenecks,
  };
  // Cada sugestão cita o número que a sustenta; sem número, não há sugestão.
  const suggestions: NonNullable<Review["suggestions"]> = [];
  const suggest = (text: string, href: string) => suggestions.push({ text, href });
  for (const s of samples.filter((x) => bottlenecks.includes(x.stage)))
    suggest(`${s.stage}: ${s.recent[0]} de ${s.recent[1]} na entrada recente contra ${s.baseline[0]} de ${s.baseline[1]} antes. Experimento possível: mudar uma coisa nessa etapa e comparar com essa base.`, "/resultados/experimentos");
  if (review.items.planned && !review.items.done)
    suggest(`Nenhuma das ${review.items.planned} ações do plano teve efeito confirmado: revise responsáveis e capacidade diária.`, "/comando");
  if (review.items.rejected) suggest(`${review.items.rejected} ação(ões) rejeitada(s): confira os motivos antes de mudar as prioridades.`, "/comando");
  const unknown = byOrigin.find((o) => o.label === (CHANNEL_LABEL.unknown ?? "unknown"));
  if (unknown) suggest(`${unknown.orders} pedido(s) sem origem registrada: preencha a origem para comparar canais.`, "/funil");
  const best = byOrigin.find((o) => o !== unknown && o.cents > 0);
  if (best) suggest(`Maior receita da semana veio de ${best.label} (${best.orders} pedido(s)): vale repetir a ação nessa origem.`, "/resultados");
  for (const hint of await processSuggestions(db, ws)) suggest(hint.text, hint.href);
  review.suggestions = suggestions;
  const running = await db.from("experiments").select(EXPERIMENT_COLS).eq("workspace_id", ws).eq("status", "running").limit(5);
  if (running.error && !missingTable(running.error)) throw new Error(running.error.message);
  review.experiments = [];
  for (const e of (running.data ?? []) as unknown as Experiment[]) {
    const m = await measureExperiment(db, ws, e);
    review.experiments.push({ name: e.name, hypothesis: e.hypothesis,
      measure: m.rows.some((r) => r.n) ? `${m.rows.map((r) => `${r.variant}: ${r.successes} de ${r.n}`).join("; ")}. ${m.verdict} (parcial)` : "sem dados suficientes" });
  }

  const content: BriefingContent = {
    day: from, generatedAt: now.toISOString(), timezone, goal: null, counts: {}, risks: [], freshness: [], limitations: [], omitted: 0, review,
  };
  // Já existe: atualiza (mesma chave), sem duplicar.
  return await saveBriefing(db, ws, "weekly", from, content) ? review : null;
}
