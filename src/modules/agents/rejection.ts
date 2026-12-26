/**
 * Reprovação com motivo. A decisão continua em decide_approval (sessão do proprietário, hash exato);
 * o motivo fica na auditoria, que o proprietário lê e a anonimização de titular já alcança.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

const ACTION = "reject_reason";
export type Rejection = { reason: string; correction: boolean };

/** Null = reprovada e motivo gravado; texto = o problema, para mostrar na tela. */
export async function rejectApproval(owner: SupabaseClient, admin: SupabaseClient, ws: string, userId: string,
  input: { id: string; hash: string; reason: string; correction: boolean }): Promise<string | null> {
  const reason = input.reason.trim().slice(0, 500);
  if (reason.length < 3) return "Escreva o motivo (ao menos 3 letras) para reprovar.";
  const { data, error } = await owner.rpc("decide_approval", { p_id: input.id, p_approve: false, p_hash: input.hash });
  if (error || data !== true) return "Não foi possível decidir: o pedido mudou, venceu ou já foi decidido.";
  const saved = await admin.from("audit_log").insert({
    workspace_id: ws, actor_id: userId, action: ACTION, entity: "approvals", entity_id: input.id,
    detail: { motivo: reason, correcao: input.correction },
  });
  return saved.error ? "O pedido foi reprovado, mas o motivo não pôde ser gravado." : null;
}

/** Só passe ids que o usuário já pôde ler em `approvals`. */
export async function rejectionReasons(db: SupabaseClient, ws: string, ids: string[]) {
  const found = new Map<string, Rejection>();
  if (!ids.length) return found;
  const { data, error } = await db.from("audit_log").select("entity_id,detail").eq("workspace_id", ws)
    .eq("action", ACTION).in("entity_id", ids);
  if (error) throw new Error(error.message);
  for (const r of data as { entity_id: string; detail: { motivo?: string; correcao?: boolean } }[]) {
    if (r.detail.motivo) found.set(r.entity_id, { reason: r.detail.motivo, correction: Boolean(r.detail.correcao) });
  }
  return found;
}
