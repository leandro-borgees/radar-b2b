import { today } from "@/lib/format";
import type { AgentHandler } from "@/modules/agents/types";
import { closeTasks, createTasks, dueActions, enrollDue } from "./followup";
import { syncRetention } from "./service";
import { prepareSurveys } from "@/modules/reputation/survey";

// A agenda vem do próprio runtime (agente desligado por padrão); por isso retention/jobs.ts fica vazio.
export const agents: AgentHandler[] = [{
  agent: "retention", kind: "retention.scan", title: "Sugerir pós-venda, recompra e recuperação", standalone: true,
  async run(ctx) {
    const day = today(ctx.workspace.timezone);
    const r = await ctx.tool("orders.read", () => ctx.tool("retention.save", () => syncRetention(ctx.db, ctx.workspaceId, {
      today: day, timezone: ctx.workspace.timezone, commercialRules: ctx.workspace.commercial_rules,
    })));
    // Tarefa exige autonomia de execução ou pedido direto; inscrição (que leva a envio) só com execução.
    let tasks = 0, closed = 0, enrolled = 0, surveys = 0;
    const due = await ctx.tool("orders.read", () => dueActions(ctx.db, ctx.workspaceId, day));
    if (ctx.manual || ctx.autonomy === "execute") {
      closed = await ctx.tool("tasks.write", () => closeTasks(ctx.db, ctx.workspaceId));
      tasks = await ctx.tool("tasks.write", () => createTasks(ctx.db, ctx.workspaceId, due));
      surveys = (await ctx.tool("retention.save", () => prepareSurveys(ctx.db, ctx.workspaceId, day))).prepared;
    }
    if (ctx.autonomy === "execute") {
      enrolled = await ctx.tool("cadence.enroll", () => enrollDue(ctx.db, ctx.workspaceId, due, day));
    }
    return {
      summary: `${r.created} ações novas de retenção a partir de ${r.purchases} compras registradas. ` +
        `${due.length} vencida(s), ${tasks} tarefa(s) nova(s), ${closed} encerrada(s), ${surveys} pesquisa(s) pós-venda em rascunho, ${enrolled} inscrição(ões) na reativação.` +
        (enrolled ? "" : " Nada foi enviado."),
      output: { ...r, due: due.length, tasks, closed, enrolled, surveys },
    };
  },
}];
