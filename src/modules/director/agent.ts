/** Executores do briefing no runtime. A tarefa guarda só contagens: agent_tasks é visível a vendas. */
import { today } from "@/lib/format";
import { createTask } from "@/modules/agents/runtime";
import type { AgentContext, AgentHandler } from "@/modules/agents/types";
import { generateBriefing } from "./briefing";
import { parseBriefing } from "./config";
import { autoDelegate } from "./delegation";
import { monthlyClose, weeklyReview } from "./review";

const zone = (ctx: AgentContext) => parseBriefing(ctx.settings?.channels, ctx.workspace.timezone).timezone;
/** O ciclo já roda por agenda própria ou já houve um nas últimas 24 h: não duplicar coleta nem custo de IA. */
async function cycleCovered(ctx: AgentContext) {
  const config = await ctx.db.from("agent_configs").select("schedule_hours").eq("workspace_id", ctx.workspaceId).eq("agent", "director").maybeSingle();
  if (config.error) throw new Error(config.error.message);
  if (config.data?.schedule_hours) return true;
  const recent = await ctx.db.from("agent_tasks").select("id").eq("workspace_id", ctx.workspaceId).eq("kind", "director.cycle")
    .gte("created_at", new Date(Date.now() - 86_400_000).toISOString()).limit(1);
  if (recent.error) throw new Error(recent.error.message);
  return recent.data.length > 0;
}
const MISSING = "aplicar a migração 0032 no banco para guardar o briefing.";

export const agents: AgentHandler[] = [
  {
    agent: "director", kind: "director.briefing", title: "Briefing do diretor",
    async run(ctx, input) {
      const day = today(zone(ctx));
      // Execução atrasada para outro dia não reescreve nada.
      if (input.day && input.day !== day) return { summary: "Briefing de um dia anterior: nada gravado." };
      const saved = await ctx.tool("plan.save", () => generateBriefing(ctx.db, ctx.workspaceId));
      if (!saved) return { summary: "Briefing não gravado.", needsHuman: MISSING };
      // Autonomia de execução: o plano aciona o ciclo dos agentes (DAG, paralelismo e retentativas do runtime).
      if (!ctx.manual && ctx.autonomy === "execute" && !await ctx.tool("tasks.read", () => cycleCovered(ctx))) {
        await ctx.tool("tasks.create", () => createTask(ctx.db, ctx.workspaceId, {
          agent: "director", kind: "director.cycle", title: "Ciclo comercial do briefing", dedupeKey: `briefing-cycle:${saved.day}`,
        }));
      }
      let delegated = 0;
      if (!ctx.manual && ctx.autonomy === "execute") {
        // O briefing já está gravado: falha aqui não o derruba.
        delegated = await ctx.tool("tasks.create", () => autoDelegate(ctx.db, ctx.workspaceId, saved.day))
          .catch((e) => { console.error("delegação automática", e instanceof Error ? e.message : e); return 0; });
      }
      return { summary: `Briefing pronto: ${saved.items} ação(ões) no plano${delegated ? `, ${delegated} delegada(s) em AUTO LIMITADO` : ""}.`, output: { ...saved, delegated } };
    },
  },
  {
    agent: "director", kind: "director.review", title: "Revisão semanal do diretor",
    async run(ctx) {
      const review = await ctx.tool("plan.save", () => weeklyReview(ctx.db, ctx.workspaceId));
      if (!review) return { summary: "Revisão não gravada.", needsHuman: MISSING };
      return { summary: `Revisão da semana de ${review.from} pronta.`, output: { week: review.from } };
    },
  },
  {
    agent: "director", kind: "director.close", title: "Fechamento mensal do diretor",
    async run(ctx) {
      const close = await ctx.tool("plan.save", () => monthlyClose(ctx.db, ctx.workspaceId));
      if (!close) return { summary: "Fechamento não gravado.", needsHuman: "aplicar a migração 0044 no banco para guardar o fechamento mensal." };
      return { summary: `Fechamento de ${close.from.slice(0, 7)} pronto.`, output: { month: close.from.slice(0, 7) } };
    },
  },
];
