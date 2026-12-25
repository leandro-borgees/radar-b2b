import type { AgentHandler } from "@/modules/agents/types";
import { registerSuggestion, suggestPartners } from "./service";

export const agents: AgentHandler[] = [{
  agent: "partners", kind: "partners.discover", title: "Localizar potenciais parceiros na base", standalone: true,
  async run(ctx) {
    const found = await ctx.tool("companies.read", () => suggestPartners(ctx.db, ctx.workspaceId, 30));
    let created = 0;
    if (found.length) {
      await ctx.tool("partnerships.save", async () => {
        for (const s of found) if ((await registerSuggestion(ctx.db, ctx.workspaceId, s, "agente de parcerias")) === "created") created++;
      });
    }
    return {
      summary: created ? `${created} prospecto(s) de parceria registrados a partir do cadastro.` : "Nenhum novo parceiro potencial na base.",
      output: { found: found.length, created },
      evidence: found.slice(0, 10).map((s) => ({ label: s.company.name, detail: s.evidence })),
      ...(created ? { needsHuman: "Revisar os prospectos em Parcerias: potencial, responsável e proposta." } : {}),
    };
  },
}];
