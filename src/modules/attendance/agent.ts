/** Agente de atendimento: qualifica leads e, se a política da operação permitir, responde no WhatsApp. */
import type { AgentHandler } from "@/modules/agents/types";
import { autoReply } from "./reply";
import { aiSchema, fieldLabel } from "./rules";
import { qualifyLead } from "./service";

export const agents: AgentHandler[] = [{
  agent: "attendance", kind: "attendance.qualify", title: "Qualificar lead",
  async run(ctx, input) {
    const id = String(input.opportunityId ?? "");
    const q = id ? await qualifyLead(ctx.db, ctx.workspaceId, id, {
      timezone: ctx.workspace.timezone, rules: ctx.workspace.commercial_rules as Record<string, number>,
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
}, {
  agent: "attendance", kind: "attendance.reply", title: "Responder cliente",
  async run(ctx, input) {
    // Resposta automática escreve no CRM e sai do Radar: exige autonomia de execução.
    if (ctx.autonomy !== "execute") return { summary: "Resposta automática exige autonomia de execução no atendimento." };
    const r = await autoReply(ctx.db, ctx.workspaceId, {
      conversationId: String(input.conversationId ?? ""), messageId: String(input.messageId ?? ""),
      timezone: ctx.workspace.timezone, rules: ctx.workspace.commercial_rules as Record<string, number>,
      ai: (system, data) => ctx.ai("qualify", system, data, aiSchema),
      step: (tool, fn) => ctx.tool(tool, fn),
    });
    return {
      summary: r.sent ? (r.status === "recorded" ? "Resposta registrada em simulação: nada foi enviado." : "Resposta enviada.") : `Sem resposta automática: ${r.reason}`,
      output: { ...r },
      needsHuman: r.needsHuman ? r.reason : undefined,
    };
  },
}];
