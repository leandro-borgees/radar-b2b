import type { SupabaseClient } from "@supabase/supabase-js";

/** Assinatura combinada com a frente WhatsApp. */
export type StartSequence = (admin: SupabaseClient, workspaceId: string, input: {
  contactId: string; opportunityId?: string; automationKind: "reactivation"; dedupeKey: string;
}) => Promise<unknown>;

/**
 * PONTO DE INTEGRAÇÃO: quando `startSequence` existir em "@/modules/whatsapp/sequences",
 * importe-a aqui e troque a linha abaixo por: export const startSequenceFn: StartSequence | null = startSequence;
 */
export const startSequenceFn: StartSequence | null = null;

export const reactivationKey = (contactId: string, externalKey: string) => `reactivation:${contactId}:${externalKey}`;
