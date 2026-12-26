import type { SupabaseClient } from "@supabase/supabase-js";
import { startSequence } from "@/modules/whatsapp/sequences";

export const reactivationKey = (contactId: string, externalKey: string) => `reactivation:${contactId}:${externalKey}`;

/**
 * Caminho único de inscrição (botão e agente). Não abre segunda abordagem para o mesmo contato
 * enquanto houver sequência de reativação ou cadência em andamento; a chave impede repetir o mesmo pedido.
 */
export async function startReactivation(admin: SupabaseClient, workspaceId: string, contactId: string, externalKey: string):
  Promise<{ started: true; id: string } | { started: false; reason: string }> {
  const open = await admin.from("sequences").select("dedupe_key").eq("workspace_id", workspaceId).eq("contact_id", contactId)
    .in("status", ["active", "paused"]).limit(50);
  if (open.error) throw new Error(open.error.message);
  if ((open.data ?? []).some((s) => String(s.dedupe_key).startsWith("reactivation:"))) {
    return { started: false, reason: "Já existe reativação em andamento para este contato." };
  }
  const cadence = await admin.from("cadence_enrollments").select("id").eq("workspace_id", workspaceId).eq("contact_id", contactId)
    .in("status", ["active", "paused"]).limit(1);
  if (cadence.error) throw new Error(cadence.error.message);
  if (cadence.data?.length) return { started: false, reason: "Contato já está numa cadência em andamento." };
  return startSequence(admin, workspaceId, { contactId, automationKind: "reactivation", dedupeKey: reactivationKey(contactId, externalKey) });
}
