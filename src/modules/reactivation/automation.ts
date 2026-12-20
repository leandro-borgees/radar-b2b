import type { SupabaseClient } from "@supabase/supabase-js";
import { startSequence } from "@/modules/whatsapp/sequences";

/** Assinatura combinada com a frente WhatsApp. */
export type StartSequence = (admin: SupabaseClient, workspaceId: string, input: {
  contactId: string; opportunityId?: string; automationKind: "reactivation"; dedupeKey: string;
}) => Promise<unknown>;

export const startSequenceFn: StartSequence | null = startSequence;

export const reactivationKey = (contactId: string, externalKey: string) => `reactivation:${contactId}:${externalKey}`;
