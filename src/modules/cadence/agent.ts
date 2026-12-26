import { promptGuidance } from "@/modules/learning/texts";
import { z } from "zod";
import { today } from "@/lib/format";
import type { AgentHandler } from "@/modules/agents/types";
import { loadContext, must } from "./context";
import { channelBlock } from "./eligibility";
import { advanceDue, autoEnroll } from "./service";
import { loadEmailSettings } from "./settings";

const schema = z.object({ messages: z.array(z.object({ id: z.string(), body: z.string().min(20).max(1000) })).max(10) });

/** Etapa de cadência do ciclo: inscreve (se a operação ligar) e avança. Cria tarefas e rascunhos; nunca envia. */
const advance: AgentHandler = {
  agent: "prospecting", kind: "prospecting.cadence", title: "Avançar cadências e montar a fila",
  async run(ctx) {
    if (!ctx.manual && ctx.autonomy !== "execute") {
      return { summary: "Cadências não avançadas por este ciclo.", needsHuman: "dar autonomia de execução à Prospecção ou avançar pela tela de Cadências." };
    }
    const { autoEnroll: enrolls } = await ctx.tool("crm.read", () => loadEmailSettings(ctx.db, ctx.workspaceId));
    const e = enrolls ? await ctx.tool("cadence.write", () => autoEnroll(ctx.db, ctx.workspaceId)) : null;
    const r = await ctx.tool("cadence.write", () => advanceDue(ctx.db, ctx.workspaceId));
    return {
      summary: `${e ? `${e.enrolled} inscrição(ões) nova(s), ` : ""}${r.created} passo(s) na fila, ${r.waiting} aguardando, ${r.stopped} encerrado(s). Nada foi enviado.`,
      output: { ...r, enrolled: e?.enrolled ?? 0 }, needsHuman: r.failed ? `${r.failed} passo(s) falharam; conferir em Cadências.`
        : e && !e.cadences ? "criar as cadências padrão em Cadências." : undefined,
    };
  },
};

export const agents: AgentHandler[] = [advance, {
  agent: "prospecting", kind: "prospecting.draft", title: "Preparar abordagens", standalone: true,
  async run(ctx) {
    const targets = await ctx.tool("crm.read", async () => {
      const stages = must(await ctx.db.from("funnel_stages").select("id").eq("workspace_id", ctx.workspaceId).eq("kind", "open")) as { id: string }[];
      const opps = must(await ctx.db.from("opportunities").select("id").eq("workspace_id", ctx.workspaceId)
        .in("stage_id", stages.map((s) => s.id)).in("score_class", ["A", "B"]).is("first_response_at", null)
        .order("score", { ascending: false }).limit(30)) as { id: string }[];
      const taken = new Set((must(await ctx.db.from("outreach_messages").select("opportunity_id").eq("workspace_id", ctx.workspaceId)
        .in("opportunity_id", opps.map((o) => o.id))) as { opportunity_id: string }[]).map((m) => m.opportunity_id));
      const out = [];
      for (const o of opps.filter((x) => !taken.has(x.id))) {
        const c = await loadContext(ctx.db, ctx.workspaceId, o.id);
        if (c.blocked || c.protectedAccount || c.opp.needs_triage) continue;
        const channel = c.contact?.email ? "email" as const : "call" as const;
        if (channelBlock(channel, c.contact, c.suppressions, "prospecting")) continue;
        const approach = c.approach(ctx.workspace.name);
        out.push({ id: o.id, contactId: c.contact!.id, channel, label: approach.label, evidence: approach.evidence, body: approach.text });
        if (out.length === 10) break;
      }
      return out;
    });
    if (!targets.length) return { summary: "Nenhuma oportunidade A ou B pendente de abordagem (rode o recálculo do score antes)." };

    const ai = await ctx.ai("draft",
      "Reescreva cada mensagem comercial em português, curta e cordial. Use somente os fatos do texto e da evidência. Não invente nomes, datas, preços, eventos nem intenções. Devolva o mesmo id." + await promptGuidance(ctx.db, ctx.workspaceId, "cadence"),
      JSON.stringify(targets.map((t) => ({ id: t.id, mensagem: t.body, evidencia: t.evidence }))), schema);
    const rewritten = new Map("data" in ai ? ai.data.messages.map((m) => [m.id, m.body]) : []);

    await ctx.tool("outreach.draft", async () => {
      must(await ctx.db.from("outreach_messages").upsert(targets.map((t) => ({
        workspace_id: ctx.workspaceId, opportunity_id: t.id, contact_id: t.contactId, channel: t.channel,
        subject: t.channel === "email" ? "Brindes personalizados" : null, body: rewritten.get(t.id) ?? t.body,
        context: { purpose: "prospecting", approach: t.label, evidence: t.evidence, source: rewritten.has(t.id) ? "ai" : "rules" },
        idempotency_key: `agent:${t.id}:${today(ctx.workspace.timezone)}`,
      })), { onConflict: "workspace_id,idempotency_key", ignoreDuplicates: true }));
    });
    return {
      summary: `${targets.length} rascunho(s) preparado(s). Nada foi enviado.`,
      evidence: targets.map((t) => ({ label: t.label, detail: t.evidence })),
      needsHuman: "revisar os rascunhos em Cadências.",
    };
  },
}];
