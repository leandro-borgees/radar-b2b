/** Agente "traffic": lê métricas e registra recomendações. Não altera campanha nenhuma. */
import type { AgentHandler } from "@/modules/agents/types";
import { analyze, saveRecommendations } from "@/modules/ads/analysis";

export const agents: AgentHandler[] = [{
  agent: "traffic", kind: "analyze", title: "Analisar mídia dos últimos 30 dias", standalone: true,
  async run(ctx) {
    const list = await ctx.tool("ads.read", () => analyze(ctx.db, ctx.workspaceId, ctx.workspace.timezone));
    const saved = await ctx.tool("recommendations.save", () => saveRecommendations(ctx.db, ctx.workspaceId, list));
    const thin = list.filter((r) => r.confidence === "insufficient").length;
    const action = list.length - thin;
    return {
      summary: list.length
        ? `${action} recomendação(ões) para revisar e ${thin} campanha(s) com amostra insuficiente.`
        : "Sem métricas reais suficientes para recomendar.",
      output: { ...saved, byKind: list.reduce<Record<string, number>>((m, r) => ({ ...m, [r.kind]: (m[r.kind] ?? 0) + 1 }), {}) },
      ...(action ? { needsHuman: "Revise as recomendações em Anúncios, Recomendações." } : {}),
    };
  },
}];
