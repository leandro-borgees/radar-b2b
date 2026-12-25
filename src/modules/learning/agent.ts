import { today } from "@/lib/format";
import type { AgentHandler } from "@/modules/agents/types";
import { saveReport } from "./report";
import { proposeChanges } from "./suggestions";

// Agenda pelo runtime (desligado por padrão); por isso learning/jobs.ts fica vazio.
export const agents: AgentHandler[] = [{
  agent: "analyst", kind: "analyst.report", title: "Relatórios do diretor e sugestões de ajuste", standalone: true,
  async run(ctx) {
    const day = today(ctx.workspace.timezone);
    await ctx.tool("metrics.read", () => ctx.tool("insights.save", async () => {
      await saveReport(ctx.db, ctx.workspaceId, "weekly", day, ctx.workspace.timezone);
      await saveReport(ctx.db, ctx.workspaceId, "monthly", day, ctx.workspace.timezone);
    }));
    const r = await ctx.tool("insights.save", () => proposeChanges(ctx.db, ctx.workspaceId, ctx.workspace.timezone, "analyst"));
    return {
      summary: `Relatórios semanal e mensal gravados; ${r.created} sugestões novas (base de ${r.sample} oportunidades). Nada foi aplicado.`,
      output: r,
      needsHuman: r.created ? "O proprietário precisa decidir as sugestões em Resultados > Estratégia." : undefined,
    };
  },
}];
