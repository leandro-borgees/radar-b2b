/** Interações (touchpoints). Gravação só pelo servidor (service_role); a primeira origem nunca é alterada. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAll } from "@/modules/reports/fetch";
import { classify } from "./channels";

export type Touchpoint = {
  opportunityId: string; channel: string; kind: string; origin: object; dedupeKey: string; occurredAt?: string;
};

/** Idempotente pela chave. false = já registrada. */
export async function recordTouchpoint(admin: SupabaseClient, workspaceId: string, t: Touchpoint): Promise<boolean> {
  const { error } = await admin.from("touchpoints").insert({
    workspace_id: workspaceId, opportunity_id: t.opportunityId, channel: t.channel.slice(0, 40), kind: t.kind,
    origin: t.origin, dedupe_key: t.dedupeKey, ...(t.occurredAt ? { occurred_at: t.occurredAt } : {}),
  });
  if (!error) return true;
  if (error.code === "23505") return false;
  throw new Error(error.message);
}

/** Pedidos do site que viraram oportunidade. A primeira origem já está na própria oportunidade. */
export async function syncTouchpoints(admin: SupabaseClient, workspaceId: string): Promise<number> {
  type Req = { id: string; opportunity_id: string | null; created_at: string; origin: Record<string, string> | null };
  const known = new Set((await fetchAll<{ dedupe_key: string }>((a, b) => admin.from("touchpoints").select("dedupe_key")
    .eq("workspace_id", workspaceId).order("id").range(a, b))).map((r) => r.dedupe_key));
  const requests = await fetchAll<Req>((a, b) => admin.from("quote_requests").select("id,opportunity_id,created_at,origin")
    .eq("workspace_id", workspaceId).order("id").range(a, b));
  let added = 0;
  for (const r of requests) {
    const dedupeKey = `quote_request:${r.id}`;
    if (!r.opportunity_id || known.has(dedupeKey)) continue;
    if (await recordTouchpoint(admin, workspaceId, {
      opportunityId: r.opportunity_id, kind: "quote_request", origin: r.origin ?? {}, occurredAt: r.created_at, dedupeKey,
      channel: classify(r.origin as never) ?? "site",
    })) added++;
  }
  return added;
}
