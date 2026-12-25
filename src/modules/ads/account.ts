/** A qual conta de anúncios uma oportunidade pertence. Ambíguo = não escolher. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { chunks, fetchAll } from "@/modules/reports/fetch";
import type { Connection } from "./connections";
import type { Provider } from "./conversion-payloads";

export type AccountOrigin = { connection_id?: string; campaign_id?: string } | null | undefined;
type Found = { conn: Connection; reason?: undefined } | { conn?: undefined; reason: string };

/**
 * Ordem: conta gravada no lead; conta da campanha; única conta do provedor.
 * A conta devolvida pode estar com erro: quem envia espera por ela, nunca troca por outra.
 */
export async function resolveConnection(db: SupabaseClient, workspaceId: string, provider: Provider,
  origin: AccountOrigin): Promise<Found> {
  const { data, error } = await db.from("connections").select("*").eq("workspace_id", workspaceId)
    .eq("provider", provider === "google" ? "google_ads" : "instagram_ads");
  if (error) throw new Error(error.message);
  const all = (data ?? []) as Connection[];
  const byId = (id: unknown) => (id ? all.find((c) => c.id === id) : undefined);
  const stored = byId(origin?.connection_id);
  if (stored) return { conn: stored };
  if (origin?.connection_id) return { reason: "A conta que recebeu o lead não existe mais: nada foi enviado." };
  if (origin?.campaign_id) {
    const found = await db.from("campaigns").select("connection_id").eq("workspace_id", workspaceId)
      .eq("external_id", origin.campaign_id);
    if (found.error) throw new Error(found.error.message);
    const hit = byId(found.data?.[0]?.connection_id);
    if (hit) return { conn: hit };
  }
  const usable = all.filter((c) => c.status !== "disabled" && c.status !== "demo");
  if (usable.length === 1) return { conn: usable[0] };
  return {
    reason: usable.length
      ? "Há mais de uma conta deste provedor e a origem não identifica qual: nada foi enviado."
      : "Aguardando conexão ativa com o provedor.",
  };
}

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
