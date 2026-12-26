/** Etapa de priorização do ciclo: o mesmo cálculo do score, registrado como tarefa auditável. */
import type { AgentHandler } from "@/modules/agents/types";
import { recalculate } from "./service";

export const agents: AgentHandler[] = [{
  agent: "prospecting", kind: "prospecting.score", title: "Priorizar oportunidades",
  async run(ctx) {
    const n = await ctx.tool("score.save", () => recalculate(ctx.db, ctx.workspaceId));
    return { summary: `${n} oportunidade(s) pontuada(s).`, output: { scored: n } };
  },
}];
