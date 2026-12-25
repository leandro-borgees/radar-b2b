/** Carrega métricas, termos e leads e grava as recomendações. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { today } from "@/lib/format";
import { fetchAll } from "@/modules/reports/fetch";
import { fillCampaigns } from "./account";
import { LIMITS, recommend, type MetricRow, type Recommendation, type TermRow } from "./recommend";

const AD_CHANNEL: Record<string, string> = { google_ads: "google_search", instagram_ads: "instagram", meta_ads: "instagram" };

export async function analyze(db: SupabaseClient, workspaceId: string, timeZone: string, now = new Date()) {
  const since = today(timeZone, new Date(now.getTime() - (LIMITS.windowDays - 1) * 86_400_000));
  const table = (name: string, cols: string) => db.from(name).select(cols).eq("workspace_id", workspaceId);
  const metrics = await fetchAll<MetricRow>((a, b) => table("ad_metrics",
    "channel,campaign_external_id,creative_key,currency,source,cost_cents,impressions,clicks").gte("day", since).order("id").range(a, b));
  const terms = await fetchAll<TermRow>((a, b) => table("ad_search_terms",
    "campaign_external_id,term,cost_cents,clicks,conversions,source").gte("day", since).order("id").range(a, b));
  const opps = await fillCampaigns(db, workspaceId, await fetchAll<{ attributed_origin: { channel?: string; campaign_id?: string; ad_id?: string } | null }>((a, b) =>
    table("opportunities", "attributed_origin").gte("created_at", `${since}T00:00:00Z`).order("id").range(a, b)));
  const campaigns = await fetchAll<{ external_id: string | null; name: string }>((a, b) =>
    table("campaigns", "external_id,name").order("id").range(a, b));
  const leads = new Map<string, number>();
  const gaps = new Set<string>();
  for (const o of opps) {
    const id = o.attributed_origin?.campaign_id;
    const channel = AD_CHANNEL[o.attributed_origin?.channel ?? ""];
    if (id) leads.set(id, (leads.get(id) ?? 0) + 1);
    else if (channel) gaps.add(channel);
  }
  const names = new Map(campaigns.flatMap((c) => (c.external_id ? [[c.external_id, c.name] as const] : [])));
  return recommend({ metrics, terms, leads, names, gaps });
}

/**
 * Item aberto é atualizado ou removido quando deixa de valer; o que a pessoa já
 * aceitou ou descartou não é reaberto. Exige cliente do servidor ou de dono/mídia.
 */
export async function saveRecommendations(db: SupabaseClient, workspaceId: string, list: Recommendation[]) {
  const table = () => db.from("ad_recommendations");
  const existing = await fetchAll<{ id: string; dedupe_key: string; status: string }>((a, b) =>
    table().select("id,dedupe_key,status").eq("workspace_id", workspaceId).order("id").range(a, b));
  const campaigns = await fetchAll<{ id: string; external_id: string | null }>((a, b) =>
    db.from("campaigns").select("id,external_id").eq("workspace_id", workspaceId).order("id").range(a, b));
  const known = new Map(existing.map((e) => [e.dedupe_key, e]));
  const must = (r: { error: { message: string; code?: string } | null }) => {
    if (r.error && r.error.code !== "23505") throw new Error(r.error.message);
  };
  let created = 0;
  for (const { campaignExternalId, ...r } of list) {
    const row = { ...r, campaign_id: campaigns.find((c) => c.external_id === campaignExternalId)?.id ?? null };
    const old = known.get(r.dedupe_key);
    if (!old) { must(await table().insert({ ...row, workspace_id: workspaceId })); created++; }
    else if (old.status === "open") must(await table().update(row).eq("workspace_id", workspaceId).eq("id", old.id));
  }
  const current = new Set(list.map((r) => r.dedupe_key));
  for (const e of existing) {
    if (e.status === "open" && !current.has(e.dedupe_key)) must(await table().delete().eq("workspace_id", workspaceId).eq("id", e.id));
  }
  return { created, total: list.length };
}
