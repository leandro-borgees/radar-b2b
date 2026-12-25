/** Aprovações de conteúdo/valor/prazo exatos. Qualquer mudança material muda o hash e invalida. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { sha256 } from "@/lib/crypto";

/** JSON com chaves ordenadas: o mesmo conteúdo gera sempre o mesmo hash. */
export function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export type ApprovalInput = {
  actionKind: string; subject: string; content: Record<string, unknown>; amountCents?: number | null;
};
export const approvalHash = (a: ApprovalInput) =>
  sha256(stable({ actionKind: a.actionKind, subject: a.subject, content: a.content, amountCents: a.amountCents ?? null }));

/** Exige cliente service_role. Pedidos anteriores do mesmo assunto são revogados. */
export async function requestApproval(db: SupabaseClient, workspaceId: string,
  a: ApprovalInput & { title: string; ttlHours?: number; taskId?: string | null }) {
  const hash = approvalHash(a);
  const old = await db.from("approvals").update({ status: "revoked" }).eq("workspace_id", workspaceId)
    .eq("action_kind", a.actionKind).eq("subject", a.subject).in("status", ["pending", "approved"]);
  if (old.error) throw new Error(old.error.message);
  const { data, error } = await db.from("approvals").insert({
    workspace_id: workspaceId, action_kind: a.actionKind, subject: a.subject, title: a.title, content: a.content,
    content_hash: hash, amount_cents: a.amountCents ?? null, task_id: a.taskId ?? null,
    expires_at: new Date(Date.now() + (a.ttlHours ?? 48) * 3600_000).toISOString(),
  }).select("id").single();
  if (error) throw new Error(error.message);
  return data.id as string;
}

/**
 * Chamar imediatamente antes do efeito externo, com o conteúdo que será de fato executado.
 * Uso único; false = não executar.
 */
export async function consumeApproval(db: SupabaseClient, workspaceId: string, id: string, a: ApprovalInput) {
  const { data, error } = await db.rpc("consume_approval",
    { p_ws: workspaceId, p_id: id, p_hash: approvalHash(a), p_amount: a.amountCents ?? null });
  if (error) throw new Error(error.message);
  return data === true;
}
