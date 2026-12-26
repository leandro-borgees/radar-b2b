/**
 * Meta mensal em pedidos fechados. Única entrada para a tela e para o briefing do diretor: `goalStatus`.
 * Passe um cliente com acesso ao financeiro (proprietário, gestor comercial ou servidor): para os demais
 * papéis o RLS esconde os valores e o resultado pareceria zero.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadEmailSettings } from "@/modules/cadence/settings";
import { loadFacts } from "@/modules/learning/data";
import { findBottlenecks, MIN_SAMPLE, reverseSimulate, wilson, type Fact } from "@/modules/learning/stats";
import { isBusinessDay, type Calendar } from "@/modules/scoring/sla";
import { addDays } from "@/modules/reactivation/queue";
import { journeys, loadFunnelEvents, stageTimes, TRANSITIONS } from "./events";
import { chunks, fetchAll } from "./fetch";
import { localDay, stillWon, isOrder, type Opp } from "./metrics";
import { loadOpportunities, loadSales, missingTable } from "./sales";

export const DEFAULT_TARGET_CENTS = 10_000_000;

export type Goal = { month: string; target_cents: number; ticket_cents: number | null;
  lead_to_proposal_bps: number | null; proposal_to_order_bps: number | null };
/** `value` em centavos (ticket) ou pontos-base (taxas). `n` é o tamanho da amostra do histórico. */
export type Assumption = { value: number | null; source: "history" | "hypothesis" | "missing"; n: number };

export function businessDaysOf(month: string, calendar: Calendar) {
  const out: string[] = [];
  for (let day = `${month}-01`; day.startsWith(month); day = addDays(day, 1)) if (isBusinessDay(day, calendar)) out.push(day);
  return out;
}

/** Meta do mês; sem ela, a do mês configurado mais recente; sem nenhuma, o padrão. */
export async function loadGoal(db: SupabaseClient, ws: string, month: string) {
  const { data, error } = await db.from("revenue_goals")
    .select("month,target_cents,ticket_cents,lead_to_proposal_bps,proposal_to_order_bps")
    .eq("workspace_id", ws).lte("month", `${month}-01`).order("month", { ascending: false }).limit(1);
  if (error && !missingTable(error)) throw new Error(error.message);
  const row = (data?.[0] ?? null) as Goal | null;
  const current = !!row && String(row.month).slice(0, 7) === month;
  return {
    available: !error,
    targetCents: row ? Number(row.target_cents) : DEFAULT_TARGET_CENTS,
    targetSource: (current ? "configured" : row ? "inherited" : "default") as "configured" | "inherited" | "default",
    // Hipóteses valem só para o mês em que foram salvas.
    saved: current ? row : null,
  };
}

export async function goalStatus(db: SupabaseClient, workspaceId: string, now: Date = new Date()) {
  const space = await db.from("workspaces").select("timezone").eq("id", workspaceId).maybeSingle();
  if (space.error) throw new Error(space.error.message);
  const timezone = String(space.data?.timezone ?? "America/Sao_Paulo");
  const today = localDay(now.toISOString(), timezone), month = today.slice(0, 7);
  const yearAgo = addDays(today, -365);

  const goal = await loadGoal(db, workspaceId, month);
  const { calendar } = await loadEmailSettings(db, workspaceId);
  const days = businessDaysOf(month, calendar);
  const elapsed = days.filter((d) => d < today).length, remaining = days.length - elapsed;

  const { opps, excluded, exclusions } = await loadOpportunities(db, workspaceId, `won_at.gte.${addDays(yearAgo, -1)}T00:00:00Z`);
  const sales = await loadSales(db, workspaceId, opps.filter(stillWon).map((o) => o.id));
  const wonOn = (o: Opp) => (o.won_at ? localDay(o.won_at, timezone) : "");
  const inMonth = (o: Opp) => wonOn(o).startsWith(month) && wonOn(o) <= today;
  const orders = opps.filter((o) => isOrder(o, sales) && inMonth(o));
  const closedCents = orders.reduce((t, o) => t + (sales.get(o.id)?.netCents ?? 0), 0);
  const gapCents = Math.max(0, goal.targetCents - closedCents);

  const facts = await loadFacts(db, workspaceId, { from: yearAgo, to: today, timezone });
  const valued = opps.filter((o) => isOrder(o, sales) && sales.has(o.id) && wonOn(o) >= yearAgo && wonOn(o) <= today);
  const decided = facts.filter((f) => f.proposal && (f.won || f.lost));
  const assume = (saved: number | null | undefined, n: number, history: () => number): Assumption =>
    saved ? { value: Number(saved), source: "hypothesis", n }
      : n >= MIN_SAMPLE ? { value: history(), source: "history", n } : { value: null, source: "missing", n };
  // Taxa do histórico em pontos-base, truncada (conservadora); zero continua zero e o simulador recusa.
  const bps = (hit: number, total: number) => Math.floor((hit * 10_000) / total);
  const rates = {
    ticket: assume(goal.saved?.ticket_cents, valued.length,
      () => Math.floor(valued.reduce((t, o) => t + sales.get(o.id)!.netCents, 0) / valued.length)),
    leadToProposal: assume(goal.saved?.lead_to_proposal_bps, facts.length,
      () => bps(facts.filter((f) => f.proposal).length, facts.length)),
    proposalToOrder: assume(goal.saved?.proposal_to_order_bps, decided.length,
      () => bps(decided.filter((f) => f.won).length, decided.length)),
  };
  const plan = reverseSimulate({ gapCents, ticketCents: rates.ticket.value, proposalToOrderBps: rates.proposalToOrder.value,
    leadToProposalBps: rates.leadToProposal.value, businessDays: remaining });

  const openProposals = await openPipeline(db, workspaceId, today, new Set(excluded.map((o) => o.id)));
  const rate = rates.proposalToOrder;
  let range: [number, number, number] | null = null, basis = "";
  if (rate.source === "hypothesis") {
    range = [rate.value! * 0.8, rate.value!, Math.min(10_000, rate.value! * 1.2)];
    basis = `hipótese digitada de fechamento ${rate.value! / 100}% (conservador e otimista variam 20%)`;
  } else if (rate.source === "history") {
    const [lo, hi] = wilson(decided.filter((f) => f.won).length, decided.length)!;
    range = [lo * 10_000, rate.value!, hi * 10_000];
    basis = `fechamento de ${decided.filter((f) => f.won).length} em ${decided.length} propostas decididas (intervalo de 95%)`;
  }
  const scenarios = range ? (["conservative", "base", "optimistic"] as const).map((key, i) => ({
    key, label: ["Conservador", "Base", "Otimista"][i], forecastCents: closedCents + Math.round((openProposals.cents * range[i]) / 10_000),
    assumption: `Pedidos fechados mais propostas abertas pela ${basis}. Não inclui leads novos nem garante que fechem neste mês.`,
  })) : [];

  // Coortes de entrada: a recente (15 a 104 dias, para dar tempo de amadurecer) contra a anterior.
  const recentFrom = addDays(today, -104), recentTo = addDays(today, -15);
  const window = (list: Fact[]) => list.filter((f) => f.createdOn >= recentFrom && f.createdOn <= recentTo);
  const older = (list: Fact[]) => list.filter((f) => f.createdOn < recentFrom);
  const sample = (stage: string, base: Fact[], hit: (f: Fact) => boolean) => ({
    stage,
    recent: [window(base).filter(hit).length, window(base).length] as [number, number],
    baseline: [older(base).filter(hit).length, older(base).length] as [number, number],
  });
  const stages = [
    sample("Lead → qualificado", facts, (f) => f.qualified),
    sample("Qualificado → proposta", facts.filter((f) => f.qualified), (f) => f.proposal),
    sample("Proposta → pedido", decided, (f) => f.won),
  ];
  // Contato, resposta, cotação e negociação saem dos eventos registrados, nas mesmas janelas de entrada.
  const events = await loadFunnelEvents(db, workspaceId, { from: yearAgo, to: today, timezone });
  const paths = journeys(events).map((j) => ({ j, day: localDay(j.lead!, timezone) }));
  for (const { stage, eligible, passed, needs } of TRANSITIONS) {
    if (needs && !paths.some((p) => needs in p.j)) continue;
    const base = paths.filter((p) => eligible(p.j));
    const count = (list: typeof base): [number, number] => [list.filter((p) => passed(p.j)).length, list.length];
    stages.push({ stage, recent: count(base.filter((p) => p.day >= recentFrom && p.day <= recentTo)),
      baseline: count(base.filter((p) => p.day < recentFrom)) });
  }

  const cancelled = opps.filter((o) => stillWon(o) && sales.get(o.id)?.cancelled && inMonth(o)).length;
  const withoutValue = orders.filter((o) => !sales.has(o.id)).length;
  const dataQuality = [
    ...(withoutValue ? [`${withoutValue} pedido(s) do mês sem proposta aprovada: contam como pedido, mas sem valor.`] : []),
    ...(!exclusions.available || !goal.available ? ["Migração 0030 não aplicada: meta não é editável e pedidos de teste ou duplicados não podem ser excluídos."] : []),
    ...(Object.values(rates).some((r) => r.source === "missing") ? [`Sem amostra de ${MIN_SAMPLE} no histórico para parte das premissas.`] : []),
  ];

  return {
    month, today, timezone,
    targetCents: goal.targetCents, targetSource: goal.targetSource,
    closedCents, orders: orders.length, ordersWithoutValue: withoutValue, cancelledOrders: cancelled,
    excludedOrders: excluded.filter((o) => stillWon(o) && inMonth(o)).length, exclusionsAvailable: exclusions.available,
    gapCents,
    businessDays: { total: days.length, elapsed, remaining },
    /** Quanto já deveria estar fechado, por dia útil encerrado, e quanto falta por dia útil (hoje incluso). */
    expectedToDateCents: days.length ? Math.round((goal.targetCents * elapsed) / days.length) : 0,
    requiredPerDayCents: remaining ? Math.ceil(gapCents / remaining) : null,
    openProposals, rates, plan, scenarios,
    bottlenecks: findBottlenecks(stages), stageSamples: stages,
    times: stageTimes(events, MIN_SAMPLE),
    dataQuality,
    orderList: orders.map((o) => ({ id: o.id, title: o.title, day: wonOn(o), netCents: sales.get(o.id)?.netCents ?? null })),
    excludedList: excluded.filter((o) => stillWon(o) && inMonth(o))
      .map((o) => ({ id: o.id, title: o.title, reason: exclusions.ids.get(o.id)! })),
  };
}
export type GoalStatus = Awaited<ReturnType<typeof goalStatus>>;

/** Propostas publicadas ainda válidas de oportunidades sem desfecho; a versão mais recente de cada orçamento. */
export async function openPipeline(db: SupabaseClient, ws: string, today: string, excluded: Set<string>) {
  const open = await fetchAll<{ quote_id: string; total_cents: number; version: number }>((a, b) => db.from("quote_versions")
    .select("quote_id,total_cents,version").eq("workspace_id", ws).eq("status", "published").gte("valid_until", today)
    .order("id").range(a, b));
  const latest = new Map<string, { total_cents: number; version: number }>();
  for (const v of open) if (v.version > (latest.get(v.quote_id)?.version ?? 0)) latest.set(v.quote_id, v);
  const quotes: { id: string; opportunity_id: string }[] = [];
  for (const ids of chunks([...latest.keys()]))
    quotes.push(...await fetchAll<{ id: string; opportunity_id: string }>((a, b) => db.from("quotes").select("id,opportunity_id")
      .eq("workspace_id", ws).in("id", ids).order("id").range(a, b)));
  const closed = new Set<string>();
  const stageKinds = new Map((await fetchAll<{ id: string; kind: string }>((a, b) =>
    db.from("funnel_stages").select("id,kind").eq("workspace_id", ws).order("id").range(a, b))).map((s) => [s.id, s.kind]));
  for (const ids of chunks(quotes.map((q) => q.opportunity_id))) {
    for (const o of await fetchAll<{ id: string; won_at: string | null; loss_reason: string | null; stage_id: string }>((a, b) =>
      db.from("opportunities").select("id,won_at,loss_reason,stage_id").eq("workspace_id", ws).in("id", ids).order("id").range(a, b)))
      // Reaberta (ganho antigo em etapa em andamento) continua aberta.
      if (o.loss_reason || stillWon({ ...o, stage_kind: stageKinds.get(o.stage_id) })) closed.add(o.id);
  }
  const live = quotes.filter((q) => !closed.has(q.opportunity_id) && !excluded.has(q.opportunity_id));
  return { count: live.length, cents: live.reduce((t, q) => t + Number(latest.get(q.id)!.total_cents), 0) };
}
