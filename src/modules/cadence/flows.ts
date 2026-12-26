/**
 * Regra central de duplicidade entre reativação, cadência e retenção (que inscreve pela reativação):
 * um contato não recebe dois acompanhamentos automáticos ao mesmo tempo. Só leitura.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { must } from "./context";

export type OpenFlows = { cadence: boolean; reactivation: boolean; proposalFollowup: boolean };

export async function openFlows(db: SupabaseClient, ws: string, contactId: string): Promise<OpenFlows> {
  const sequences = must(await db.from("sequences").select("dedupe_key,automation_id").eq("workspace_id", ws)
    .eq("contact_id", contactId).in("status", ["active", "paused"]).limit(50)) as { dedupe_key: string; automation_id: string }[];
  const followups = sequences.length
    ? (must(await db.from("automations").select("id").eq("workspace_id", ws).eq("kind", "proposal_followup")) as { id: string }[]).map((a) => a.id)
    : [];
  const cadence = must(await db.from("cadence_enrollments").select("id").eq("workspace_id", ws).eq("contact_id", contactId)
    .in("status", ["active", "paused"]).limit(1)) as unknown[];
  return {
    cadence: cadence.length > 0,
    reactivation: sequences.some((s) => String(s.dedupe_key).startsWith("reactivation:")),
    proposalFollowup: sequences.some((s) => followups.includes(s.automation_id)),
  };
}
