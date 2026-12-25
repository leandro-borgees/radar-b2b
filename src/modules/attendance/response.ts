/** Primeira resposta humana. Envio simulado, nota, falha e automação não contam. */
import type { SupabaseClient } from "@supabase/supabase-js";

const must = <T>(r: { data: T; error: { message: string } | null }) => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};
const SENT = ["accepted", "sent", "delivered", "read"];
type Msg = { direction: string; status: string; idempotency_key: string | null; created_at: string };

export const isHumanReply = (m: Omit<Msg, "created_at">) =>
  m.direction === "manual_log" || (m.direction === "out" && !!m.idempotency_key?.startsWith("manual:") && SENT.includes(m.status));

/** Chamar quando uma resposta humana sai pela conversa. `at` é o momento real da saída. */
export async function markResponded(db: SupabaseClient, ws: string, conversationId: string, at = new Date().toISOString()) {
  const conv = must(await db.from("conversations").select("contact_id,opportunity_id").eq("workspace_id", ws).eq("id", conversationId).maybeSingle()) as
    { contact_id: string | null; opportunity_id: string | null } | null;
  if (!conv) return;
  const ids = conv.opportunity_id ? [conv.opportunity_id]
    : conv.contact_id
      ? (must(await db.from("opportunities").select("id").eq("workspace_id", ws).eq("contact_id", conv.contact_id)
          .gte("inbound_at", "1970-01-01")) as { id: string }[]).map((o) => o.id)
      : [];
  if (!ids.length) return;
  must(await db.from("opportunities").update({ first_response_at: at }).eq("workspace_id", ws).in("id", ids).is("first_response_at", null));
}

/** Depois de um envio: falha ao marcar o prazo não pode parecer falha de envio (geraria reenvio). */
export async function noteResponse(db: SupabaseClient, ws: string, conversationId: string) {
  try {
    await markResponded(db, ws, conversationId);
  } catch (e) {
    console.error("primeira resposta", conversationId, e instanceof Error ? e.message : e);
  }
}

/** Para respostas dadas antes de existir a oportunidade ou a marca de entrada. */
export async function backfillResponse(db: SupabaseClient, ws: string, opportunityId: string, conversationIds: string[], since: string) {
  if (!conversationIds.length) return;
  const rows = must(await db.from("messages").select("direction,status,idempotency_key,created_at").eq("workspace_id", ws)
    .in("conversation_id", conversationIds).in("direction", ["out", "manual_log"]).gte("created_at", since)
    .order("created_at").limit(100)) as Msg[];
  const first = rows.find(isHumanReply);
  if (!first) return;
  must(await db.from("opportunities").update({ first_response_at: new Date(first.created_at).toISOString() })
    .eq("workspace_id", ws).eq("id", opportunityId).is("first_response_at", null));
}
