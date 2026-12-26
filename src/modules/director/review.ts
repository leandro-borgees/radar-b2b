/** Revisão semanal: o previsto guardado no primeiro briefing da semana contra os pedidos de fato fechados. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { today } from "@/lib/format";
import { loadEmailSettings } from "@/modules/cadence/settings";
import { addDays } from "@/modules/reactivation/queue";
import { goalStatus } from "@/modules/reports/goal";
import { chunks, fetchAll } from "@/modules/reports/fetch";
import { missingTable } from "@/modules/reports/sales";
import { isBusinessDay } from "@/modules/scoring/sla";
import { CHANNEL_LABEL } from "@/modules/agents/plan";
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
};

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
  for (const end of ends) {
    const g = await goalStatus(db, ws, new Date(`${end}T23:00:00-03:00`));
    orders.push(...g.orderList.filter((o) => o.day >= from && o.day <= to));
    bottlenecks = g.bottlenecks.map((b) => b.stage);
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
  const origins = new Map<string, string>();
  for (const part of chunks(counted.map((o) => o.id)))
    for (const r of await fetchAll<{ id: string; attributed_origin: { channel?: string } | null }>((a, b) => db.from("opportunities")
      .select("id,attributed_origin").eq("workspace_id", ws).in("id", part).order("id").range(a, b)))
      origins.set(r.id, r.attributed_origin?.channel || "unknown");
  const byOrigin = [...Map.groupBy(counted, (o) => origins.get(o.id) ?? "unknown")]
    .map(([k, list]) => ({ label: CHANNEL_LABEL[k] ?? k, orders: list.length, cents: list.reduce((t, o) => t + (o.netCents ?? 0), 0) }))
    .sort((a, b) => b.cents - a.cents);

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
  const content: BriefingContent = {
    day: from, generatedAt: now.toISOString(), timezone, goal: null, counts: {}, risks: [], freshness: [], limitations: [], omitted: 0, review,
  };
  // Já existe: atualiza (mesma chave), sem duplicar.
  return await saveBriefing(db, ws, "weekly", from, content) ? review : null;
}
