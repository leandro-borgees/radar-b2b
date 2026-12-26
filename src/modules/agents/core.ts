/** Diretor estratégico e agente de qualidade: leem o que as outras frentes gravaram. */
import { stillWon } from "@/modules/reports/metrics";
import { loadExclusions, loadSales } from "@/modules/reports/sales";
import { promptGuidance } from "@/modules/learning/texts";
import { today } from "@/lib/format";
import { z } from "zod";
import { parseSettings } from "@/modules/cadence/settings";
import { unansweredLeads } from "@/modules/crm/lead-alert";
import { MIN_SAMPLE } from "@/modules/learning/stats";
import { fetchAll } from "@/modules/reports/fetch";
import { buildPlan, buildRisks, channelStrategy, findIssues, weekOf, type Budget, type ChannelFacts, type PlanFacts, type WeekPlan } from "./plan";
import type { AgentContext, AgentHandler } from "./types";

const count = async (ctx: AgentContext, table: string, filter: (q: ReturnType<typeof query>) => ReturnType<typeof query>) => {
  const { count: n, error } = await filter(query(ctx, table));
  if (error) throw new Error(error.message);
  return n ?? 0;
};
const query = (ctx: AgentContext, table: string) =>
  ctx.db.from(table).select("id", { count: "exact", head: true }).eq("workspace_id", ctx.workspaceId);

export async function planFacts(ctx: AgentContext): Promise<PlanFacts> {
  const day = today(ctx.workspace.timezone);
  const now = new Date().toISOString();
  const leads = await unansweredLeads(ctx.db, ctx.workspaceId, ctx.workspace.timezone);
  return {
    day,
    newSignals: await count(ctx, "signals", (q) => q.eq("status", "new")),
    overdueFollowups: await count(ctx, "opportunities", (q) => q.lt("next_action_at", now).is("won_at", null).is("loss_reason", null)),
    openTasksDue: await count(ctx, "tasks", (q) => q.is("done_at", null).lte("due_at", now)),
    classA: await count(ctx, "opportunities", (q) => q.eq("score_class", "A").is("won_at", null).is("loss_reason", null)),
    unanswered: leads.waiting,
    slaOverdue: leads.overdue,
    adRecommendations: await count(ctx, "ad_recommendations", (q) => q.eq("status", "open")),
    connectionErrors: await count(ctx, "connections", (q) => q.eq("status", "error")),
    expiringAuthorizations: await count(ctx, "ad_authorizations", (q) => q.is("revoked_at", null)
      .gt("expires_at", now).lte("expires_at", new Date(Date.now() + 3 * 86_400_000).toISOString())),
    pendingApprovals: await count(ctx, "approvals", (q) => q.eq("status", "pending").gt("expires_at", now)),
    failedTasks: await count(ctx, "agent_tasks", (q) => q.eq("status", "failed")),
    waitingHuman: await count(ctx, "agent_tasks", (q) => q.eq("status", "waiting_human")),
    failedSources: await count(ctx, "signal_sources", (q) => q.eq("health", "error")),
  };
}

/** Verba mensal informada e gasto do mês em reais (sem demonstração). */
async function mediaBudget(ctx: AgentContext, day: string): Promise<Budget> {
  const spend = await fetchAll<{ cost_cents: number; source: string }>((a, b) => ctx.db.from("ad_metrics")
    .select("cost_cents,source").eq("workspace_id", ctx.workspaceId).eq("currency", "BRL")
    .gte("day", `${day.slice(0, 7)}-01`).lte("day", day).order("id").range(a, b));
  const real = spend.filter((m) => m.source !== "demo");
  return {
    limitCents: Number(ctx.settings?.monthly_media_budget_cents ?? 0),
    spentCents: real.length ? real.reduce((t, m) => t + Number(m.cost_cents), 0) : null,
  };
}

const AD_CHANNEL: Record<string, string> = { google_ads: "google_search", instagram_ads: "instagram", meta_ads: "instagram" };
/** Leads e vendas por canal dos últimos 90 dias; contatos e respostas dos últimos 30. */
const LEAD_DAYS = 90, CONTACT_DAYS = 30;

/** Semana corrente a partir do que está registrado: objetivos, capacidade, cotas, verba e canais. */
export async function weekPlan(ctx: AgentContext, facts: PlanFacts, budget: Budget): Promise<WeekPlan> {
  const since = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  const opps = await fetchAll<{ id: string; first_origin: { channel?: string } | null; won_at: string | null; loss_reason: string | null; stage_id: string }>((a, b) => ctx.db.from("opportunities")
    .select("id,first_origin,won_at,loss_reason,stage_id").eq("workspace_id", ctx.workspaceId).gte("created_at", since(LEAD_DAYS)).order("id").range(a, b));
  const messages = await fetchAll<{ channel: string; direction: string; status: string }>((a, b) => ctx.db.from("outreach_messages")
    .select("channel,direction,status").eq("workspace_id", ctx.workspaceId).gte("created_at", since(CONTACT_DAYS)).order("id").range(a, b));
  const spend = await fetchAll<{ channel: string; cost_cents: number; source: string }>((a, b) => ctx.db.from("ad_metrics")
    .select("channel,cost_cents,source").eq("workspace_id", ctx.workspaceId).eq("currency", "BRL")
    .gte("day", `${facts.day.slice(0, 7)}-01`).lte("day", facts.day).order("id").range(a, b));
  const channels = new Map<string, ChannelFacts>();
  // Venda pela mesma regra do painel: sem excluídos, reabertos ou cancelados.
  const stages = await fetchAll<{ id: string; kind: string }>((a, b) =>
    ctx.db.from("funnel_stages").select("id,kind").eq("workspace_id", ctx.workspaceId).order("id").range(a, b));
  const kinds = new Map(stages.map((s) => [s.id, s.kind]));
  const { ids: excluded } = await loadExclusions(ctx.db, ctx.workspaceId);
  const counted = opps.filter((o) => !excluded.has(o.id)).map((o) => ({ ...o, stage_kind: kinds.get(o.stage_id) }));
  const sales = await loadSales(ctx.db, ctx.workspaceId, counted.filter(stillWon).map((o) => o.id));
  const at = (channel: string) => {
    const found = channels.get(channel) ?? { channel, leads: 0, won: 0, spentCents: null, contacts: 0, replies: 0 };
    channels.set(channel, found);
    return found;
  };
  for (const o of counted) {
    const raw = o.first_origin?.channel || "unknown";
    const row = at(AD_CHANNEL[raw] ?? raw);
    row.leads++;
    if (stillWon(o) && !sales.get(o.id)?.cancelled) row.won++;
  }
  for (const m of messages) {
    if (m.direction === "in") at(m.channel).replies++;
    else if (["sent", "done_manual", "replied"].includes(m.status)) at(m.channel).contacts++;
  }
  for (const m of spend) {
    if (m.source === "demo") continue;
    const row = at(m.channel);
    row.spentCents = (row.spentCents ?? 0) + Number(m.cost_cents);
  }
  const s = (ctx.settings ?? {}) as { goals?: string | null; segments?: string[]; regions?: string[]; daily_capacity?: number; channels?: unknown };
  const { email, calendar } = parseSettings(s.channels);
  const perDay = s.daily_capacity ?? 20;
  const whatsapp = Number((ctx.workspace.commercial_rules as { whatsapp_daily_limit?: number } | null)?.whatsapp_daily_limit);
  return {
    ...weekOf(facts.day),
    objectives: { goals: s.goals ?? null, segments: s.segments ?? [], regions: s.regions ?? [] },
    capacity: {
      perDay, workDays: calendar.workDays.length, perWeek: perDay * calendar.workDays.length,
      overdueFollowups: facts.overdueFollowups, openTasks: facts.openTasksDue, classA: facts.classA,
      drafts: await count(ctx, "outreach_messages", (q) => q.eq("status", "draft")),
    },
    quotas: { emailPerDay: email.mode === "off" ? null : email.dailyLimit, emailMode: email.mode, whatsappPerDay: whatsapp || null },
    budget,
    channels: channelStrategy([...channels.values()], { minSample: MIN_SAMPLE, emailMode: email.mode }),
  };
}

export const agents: AgentHandler[] = [
  {
    agent: "director", kind: "director.plan", title: "Plano do dia", standalone: true,
    async run(ctx) {
      const facts = await ctx.tool("metrics.read", () => planFacts(ctx));
      const plan = buildPlan(facts);
      const budget = await ctx.tool("metrics.read", () => mediaBudget(ctx, facts.day));
      const risks = buildRisks(facts, budget);
      // A IA só redige a síntese; números e prioridades vêm das regras.
      const note = await ctx.ai("plan", "Você resume em até 3 frases, em português, o dia comercial a partir dos números. Não invente dados." + await promptGuidance(ctx.db, ctx.workspaceId, "plan"),
        JSON.stringify({ goals: ctx.settings?.goals ?? null, facts, budget, risks, priorities: plan.map((p) => p.text) }), z.object({ note: z.string().max(600) }));
      const week = await ctx.tool("metrics.read", () => weekPlan(ctx, facts, budget));
      const content = { facts, priorities: plan, budget, risks, week, note: "data" in note ? note.data.note : null };
      await ctx.tool("plan.save", async () => {
        const { error } = await ctx.db.from("director_reports").upsert(
          { workspace_id: ctx.workspaceId, kind: "daily", period_start: facts.day, content },
          { onConflict: "workspace_id,kind,period_start" });
        if (error) throw new Error(error.message);
      });
      return { summary: plan.length ? `${plan.length} prioridade(s) para hoje.` : "Nada urgente para hoje.", output: content };
    },
  },
  {
    agent: "quality", kind: "quality.check", title: "Conferir integridade dos registros", standalone: true,
    async run(ctx) {
      const rows = await ctx.tool("records.read", async () => {
        const [signals, opps] = await Promise.all([
          ctx.db.from("signals").select("id,company_name,source_url,evidence,fact_level,occurs_on,status")
            .eq("workspace_id", ctx.workspaceId).in("status", ["new", "needs_review"]).limit(500),
          ctx.db.from("opportunities").select("id,title,next_action,score,scored_at,won_at,loss_reason")
            .eq("workspace_id", ctx.workspaceId).is("won_at", null).is("loss_reason", null).limit(500),
        ]);
        if (signals.error || opps.error) throw new Error((signals.error ?? opps.error)!.message);
        return { signals: signals.data, opportunities: opps.data };
      });
      const issues = findIssues(rows.signals, rows.opportunities, today(ctx.workspace.timezone));
      await ctx.tool("findings.save", () => ctx.memory.set("last_findings", issues, "quality.check"));
      return {
        summary: issues.length ? `${issues.length} ponto(s) para revisar.` : "Nenhum problema encontrado.",
        output: { issues: issues.slice(0, 100) },
        needsHuman: issues.length ? "revisar os registros apontados." : undefined,
      };
    },
  },
];
