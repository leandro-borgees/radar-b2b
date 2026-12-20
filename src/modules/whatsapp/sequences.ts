import type { SupabaseClient } from "@supabase/supabase-js";

/** CONTRATO (dono: frente WhatsApp). Todas exigem cliente admin. */
export async function stopSequences(_admin: SupabaseClient, _workspaceId: string,
  _target: { opportunityId?: string; contactId?: string }, _reason: string): Promise<void> {}

/** Por que este contato não pode receber automação agora; null se pode. */
export async function automationBlock(_admin: SupabaseClient, _workspaceId: string, _contactId: string,
  _category: "utility" | "marketing"): Promise<string | null> {
  return "Automação ainda não configurada.";
}
