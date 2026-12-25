/** Agente de atendimento: qualifica um lead por tarefa. Nunca envia mensagem nem cria cotação sozinho. */
import type { AgentHandler } from "@/modules/agents/types";
import { fieldLabel } from "./rules";
import { qualifyLead } from "./service";

export const agents: AgentHandler[] = [{
  agent: "attendance", kind: "attendance.qualify", title: "Qualificar lead",
  async run(ctx, input) {
    const id = String(input.opportunityId ?? "");
    const q = id ? await qualifyLead(ctx.db, ctx.workspaceId, id, {
      timezone: ctx.workspace.timezone,
      ai: (system, data, schema) => ctx.ai("qualify", system, data, schema),
      step: (tool, fn) => ctx.tool(tool, fn),
      // Marcar entrada e resposta altera o CRM: só a pedido do operador ou com autonomia de execução.
      crm: ctx.manual || ctx.autonomy === "execute",
    }) : null;
    if (!q) return { summary: "Lead não encontrado.", needsHuman: "informe uma oportunidade de atendimento." };
    return {
      summary: q.missing.length ? `Qualificação salva. Faltam: ${q.missing.map(fieldLabel).join(", ")}.` : "Qualificação completa salva.",
      output: { opportunityId: id, source: q.source, missing: q.missing, nextAction: q.nextAction },
      needsHuman: q.needsHuman ? `${q.handoffReason}.` : undefined,
    };
  },
}];
