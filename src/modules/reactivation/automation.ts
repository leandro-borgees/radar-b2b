import type { SupabaseClient } from "@supabase/supabase-js";
import { openFlows } from "@/modules/cadence/flows";
import { startSequence } from "@/modules/whatsapp/sequences";

export const reactivationKey = (contactId: string, externalKey: string) => `reactivation:${contactId}:${externalKey}`;

/**
 * Caminho único de inscrição (botão e agente). Não abre segunda abordagem para o mesmo contato
 * enquanto houver outro acompanhamento em andamento (ver cadence/flows); a chave impede repetir o mesmo pedido.
 */
export async function startReactivation(admin: SupabaseClient, workspaceId: string, contactId: string, externalKey: string):
  Promise<{ started: true; id: string } | { started: false; reason: string }> {
  const open = await openFlows(admin, workspaceId, contactId);
  if (open.reactivation) return { started: false, reason: "Já existe reativação em andamento para este contato." };
  if (open.cadence) return { started: false, reason: "Contato já está numa cadência em andamento." };
  if (open.proposalFollowup) return { started: false, reason: "Há uma proposta em acompanhamento com este contato." };
  return startSequence(admin, workspaceId, { contactId, automationKind: "reactivation", dedupeKey: reactivationKey(contactId, externalKey) });
}
