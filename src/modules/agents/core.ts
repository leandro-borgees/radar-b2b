/** Diretor estratégico e agente de qualidade: leem o que as outras frentes gravaram. */
import { today } from "@/lib/format";
import { z } from "zod";
import { buildPlan, findIssues, type PlanFacts } from "./plan";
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
  return {
    day,
    newSignals: await count(ctx, "signals", (q) => q.eq("status", "new")),
    overdueFollowups: await count(ctx, "opportunities", (q) => q.lt("next_action_at", now).is("won_at", null).is("loss_reason", null)),
    openTasksDue: await count(ctx, "tasks", (q) => q.is("done_at", null).lte("due_at", now)),
    classA: await count(ctx, "opportunities", (q) => q.eq("score_class", "A").is("won_at", null).is("loss_reason", null)),
    unanswered: await count(ctx, "opportunities", (q) => q.not("inbound_at", "is", null).is("first_response_at", null)),
    pendingApprovals: await count(ctx, "approvals", (q) => q.eq("status", "pending").gt("expires_at", now)),
    failedTasks: await count(ctx, "agent_tasks", (q) => q.eq("status", "failed")),
    waitingHuman: await count(ctx, "agent_tasks", (q) => q.eq("status", "waiting_human")),
    failedSources: await count(ctx, "signal_sources", (q) => q.eq("health", "error")),
  };
}

export const agents: AgentHandler[] = [
  {
    agent: "director", kind: "director.plan", title: "Plano do dia", standalone: true,
    async run(ctx) {
      const facts = await ctx.tool("metrics.read", () => planFacts(ctx));
      const plan = buildPlan(facts);
      // A IA só redige a síntese; números e prioridades vêm das regras.
      const note = await ctx.ai("plan", "Você resume em até 3 frases, em português, o dia comercial a partir dos números. Não invente dados.",
        JSON.stringify({ goals: ctx.settings?.goals ?? null, facts, priorities: plan.map((p) => p.text) }), z.object({ note: z.string().max(600) }));
      const content = { facts, priorities: plan, note: "data" in note ? note.data.note : null };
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
