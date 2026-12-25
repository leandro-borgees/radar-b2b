/** Agente "creative": só cria rascunhos para briefings que ainda não têm peça. */
import type { AgentContext, AgentHandler } from "@/modules/agents/types";
import { isTextKind, KINDS, type TextKind } from "./rules";
import { copySchema, draftText, type Writer } from "./service";

const writer = (ctx: AgentContext): Writer => async (system, data) => {
  const res = await ctx.ai("copy", system, data, copySchema);
  return "error" in res ? res : { body: res.data.body, model: "modelo do agente (ver uso de IA)" };
};

async function pendingBriefs(ctx: AgentContext) {
  const [briefs, assets] = await Promise.all([
    ctx.db.from("creative_briefs").select("id").eq("workspace_id", ctx.workspaceId).order("created_at", { ascending: false }).limit(100),
    ctx.db.from("creative_assets").select("brief_id").eq("workspace_id", ctx.workspaceId).limit(1000),
  ]);
  if (briefs.error || assets.error) throw new Error((briefs.error ?? assets.error)!.message);
  const used = new Set((assets.data as { brief_id: string | null }[]).map((a) => a.brief_id));
  return (briefs.data as { id: string }[]).filter((b) => !used.has(b.id)).map((b) => b.id).slice(0, 3);
}

export const agents: AgentHandler[] = [{
  agent: "creative", kind: "creative.draft", title: "Rascunhar material dos briefings sem peça", standalone: true,
  async run(ctx, input) {
    const kind: TextKind = typeof input.kind === "string" && isTextKind(input.kind) ? input.kind : "post";
    const ids = typeof input.briefId === "string" ? [input.briefId] : await ctx.tool("catalog.read", () => pendingBriefs(ctx));
    const made: { id: string; source: string; flags: number }[] = [];
    for (const briefId of ids) {
      const r = await ctx.tool("assets.save", () => draftText(ctx.db, ctx.workspaceId, briefId, kind, { write: writer(ctx) }));
      made.push({ id: r.id, source: r.source, flags: r.flags.length });
    }
    return {
      summary: made.length ? `${made.length} rascunho(s) de ${KINDS[kind].toLowerCase()} criados.` : "Nenhum briefing sem peça.",
      output: { assets: made },
      needsHuman: made.length ? "revisar os rascunhos no Estúdio criativo." : undefined,
    };
  },
}];
