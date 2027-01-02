/** A qual conta de anúncios uma oportunidade pertence. Ambíguo = não escolher. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { chunks, fetchAll } from "@/modules/reports/fetch";

type AdRef = { ad_id?: string; campaign_id?: string } | null;

/**
 * Completa a campanha pelo anúncio na leitura: a métrica costuma ser importada depois
 * do lead, e a origem gravada nele não muda.
 */
export async function fillCampaigns<T extends { attributed_origin: AdRef }>(db: SupabaseClient, workspaceId: string, list: T[]) {
  const pending = [...new Set(list.flatMap((l) =>
    l.attributed_origin?.ad_id && !l.attributed_origin.campaign_id ? [l.attributed_origin.ad_id] : []))];
  const found = new Map<string, string>();
  for (const ids of chunks(pending)) {
    const rows = await fetchAll<{ creative_key: string; campaign_external_id: string }>((a, b) => db.from("ad_metrics")
      .select("creative_key,campaign_external_id").eq("workspace_id", workspaceId).in("creative_key", ids).order("id").range(a, b));
    for (const r of rows) found.set(r.creative_key, r.campaign_external_id);
  }
  return list.map((l) => {
    const campaign = found.get(l.attributed_origin?.ad_id ?? "");
    return campaign && !l.attributed_origin?.campaign_id
      ? { ...l, attributed_origin: { ...l.attributed_origin, campaign_id: campaign } } : l;
  });
}
