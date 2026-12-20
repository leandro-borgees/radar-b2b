import type { SupabaseClient } from "@supabase/supabase-js";

/** CONTRATO (dono: frente de anúncios). Idempotente por oportunidade e tipo. */
export async function queueConversion(_admin: SupabaseClient,
  _input: { workspaceId: string; opportunityId: string; kind: "qualified_quote" | "sale_won" }): Promise<void> {}
