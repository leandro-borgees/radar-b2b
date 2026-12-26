"use server";

import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import { pastedLinkBlock } from "@/modules/quality/preflight";

/** O wa.me não passa pelo envio do sistema: o link de proposta é conferido aqui antes de liberar. */
export async function checkDraftLink(target: { conversationId?: string; opportunityId?: string }, text: string): Promise<string | null> {
  const { workspace } = await requireContext(COMMERCIAL);
  try {
    return await pastedLinkBlock(adminClient(), workspace.id, { ...target, text: String(text).slice(0, 4000) });
  } catch {
    return "Não foi possível conferir o link. Tente de novo.";
  }
}
