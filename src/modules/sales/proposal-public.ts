/**
 * Decisão do cliente na proposta pública. A gravação continua atômica em respond_proposal
 * (link, versão e validade conferidos no banco). Recusa é registrada como pedido de ajuste com
 * marcador no comentário: o esquema atual não tem o estado "recusada" e assim a versão não pode
 * mais ser aprovada. Nada é marcado como venda nem como perdido sem uma pessoa.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { sha256 } from "@/lib/crypto";
import { must } from "@/modules/whatsapp/context";
import { stopSequences } from "@/modules/whatsapp/sequences";

export const DECLINED = "[Recusada pelo cliente]";
export const DECISIONS = ["approved", "changes_requested", "declined"] as const;
export type Decision = (typeof DECISIONS)[number];
export const isDeclined = (comment: string | null | undefined) => !!comment?.startsWith(DECLINED);

const ACTIVITY: Record<Decision, string> = {
  approved: "Cliente aprovou a proposta pelo link.",
  changes_requested: "Cliente pediu revisão da proposta pelo link.",
  declined: "Cliente recusou a proposta pelo link.",
};

export async function decideProposal(db: SupabaseClient, o: { token: string; version: string; decision: Decision; name: string; comment: string }) {
  // O cliente não consegue forjar o marcador de recusa num pedido de ajuste.
  const typed = o.comment.replaceAll(DECLINED, "").trim();
  const comment = o.decision === "declined" ? `${DECLINED} ${typed}`.trim() : typed;
  const hash = sha256(o.token);
  const result = must(await db.rpc("respond_proposal", {
    p_token_hash: hash, p_version: o.version, p_decision: o.decision === "approved" ? "approved" : "changes_requested",
    p_name: o.name, p_comment: comment || null,
  })) as string;
  if (result !== "ok") return result;
  // A decisão já está gravada: falha no CRM não pode virar erro para o cliente.
  try {
    const link = must(await db.from("proposal_links").select("workspace_id,quote_id").eq("token_hash", hash).single())!;
    const ws = link.workspace_id as string;
    const quote = must(await db.from("quotes").select("number,opportunity_id").eq("workspace_id", ws).eq("id", link.quote_id).single())!;
    const opportunityId = quote.opportunity_id as string;
    must(await db.from("activities").insert({
      workspace_id: ws, opportunity_id: opportunityId, kind: "proposal",
      body: [ACTIVITY[o.decision], typed && `Comentário: ${typed}`].filter(Boolean).join(" "),
    }));
    await stopSequences(db, ws, { opportunityId }, "Cliente respondeu à proposta");
    if (o.decision !== "approved") {
      must(await db.from("tasks").insert({
        workspace_id: ws, opportunity_id: opportunityId,
        title: `${o.decision === "declined" ? "Proposta recusada" : "Revisar proposta"}: cotação ${quote.number}`, due_at: new Date().toISOString(),
      }));
    }
  } catch (e) {
    console.error("decisão da proposta no CRM", e instanceof Error ? e.message : e);
  }
  return result;
}
