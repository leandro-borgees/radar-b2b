import { today } from "@/lib/format";
import type { AgentHandler } from "@/modules/agents/types";
import { syncRetention } from "./service";

// A agenda vem do próprio runtime (agente desligado por padrão); por isso retention/jobs.ts fica vazio.
export const agents: AgentHandler[] = [{
  agent: "retention", kind: "retention.scan", title: "Sugerir pós-venda, recompra e recuperação", standalone: true,
  async run(ctx) {
    const day = today(ctx.workspace.timezone);
    const r = await ctx.tool("orders.read", () => ctx.tool("retention.save", () => syncRetention(ctx.db, ctx.workspaceId, {
      today: day, timezone: ctx.workspace.timezone, commercialRules: ctx.workspace.commercial_rules,
    })));
    return {
      summary: `${r.created} ações novas de retenção a partir de ${r.purchases} compras registradas. Nada foi enviado.`,
      output: r,
    };
  },
}];
