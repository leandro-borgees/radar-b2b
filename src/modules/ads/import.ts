import type { SupabaseClient } from "@supabase/supabase-js";
import { getConnection, googleAuth, metaToken } from "./connections";
import { microsToCents, search } from "./google";
import type { Fetch } from "./http";
import { actId, metaGet } from "./meta";
import { fromGoogle, fromMeta, metricKey, reconcile, type GoogleRow, type Metric, type MetaRow } from "./metrics";

const isDay = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d);
const conflict = "workspace_id,channel,campaign_external_id,creative_key,day";

/**
 * Grava sem duplicar. API substitui arquivo/demo do mesmo dia da campanha;
 * arquivo não sobrescreve dia já vindo da API.
 */
export async function storeMetrics(db: SupabaseClient, workspaceId: string, rows: Metric[]) {
  const groups = new Map<string, Metric[]>();
  for (const r of rows) {
    const k = `${r.channel}|${r.campaign_external_id}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  let written = 0, skipped = 0;
  for (const list of groups.values()) {
    const { channel, campaign_external_id, source } = list[0];
    const days = [...new Set(list.map((r) => r.day))];
    let keep = list;
    if (source === "api") {
      const { error } = await db.from("ad_metrics").delete().eq("workspace_id", workspaceId).eq("channel", channel)
        .eq("campaign_external_id", campaign_external_id).in("day", days).neq("source", "api");
      if (error) throw new Error(error.message);
    } else {
      const { data, error } = await db.from("ad_metrics").select("day").eq("workspace_id", workspaceId).eq("channel", channel)
        .eq("campaign_external_id", campaign_external_id).in("day", days).eq("source", "api");
      if (error) throw new Error(error.message);
      const fromApi = new Set((data ?? []).map((d) => d.day as string));
      keep = list.filter((r) => !fromApi.has(r.day));
      skipped += list.length - keep.length;
    }
    for (let i = 0; i < keep.length; i += 500) {
      const chunk = keep.slice(i, i + 500);
      const { error } = await db.from("ad_metrics")
        .upsert(chunk.map((r) => ({ ...r, workspace_id: workspaceId })), { onConflict: conflict });
      if (error) throw new Error(error.message);
      written += chunk.length;
    }
  }
  return { written, skipped };
}

async function metaInsights(f: Fetch, token: string, account: string, level: "ad" | "campaign", since: string, until: string) {
  const out: MetaRow[] = [];
  let after = "";
  for (let page = 0; page < 200; page++) {
    const r: { data: MetaRow[]; paging?: { cursors?: { after?: string }; next?: string } } =
      await metaGet(f, token, `${actId(account)}/insights`, {
        level, time_increment: "1", time_range: JSON.stringify({ since, until }), breakdowns: "publisher_platform", limit: "500",
        fields: `campaign_id,${level === "ad" ? "ad_id," : ""}spend,impressions,clicks,account_currency`,
        ...(after ? { after } : {}),
      });
    out.push(...r.data);
    after = r.paging?.cursors?.after ?? "";
    if (!r.paging?.next || !after) return out;
  }
  throw new Error("Período grande demais: reduza o intervalo.");
}

export async function importFromApi(admin: SupabaseClient, workspaceId: string, connectionId: string,
  since: string, until: string, f: Fetch = fetch) {
  if (!isDay(since) || !isDay(until) || since > until) throw new Error("Período inválido.");
  const conn = await getConnection(admin, workspaceId, connectionId);
  if (!conn || conn.status !== "connected") throw new Error("Conta não conectada.");
  const { currency, timezone } = conn.config;
  if (!currency || !timezone) throw new Error("Moeda/fuso da conta desconhecidos. Verifique a conexão.");
  let ads: Metric[], campaigns: Metric[], excluded = 0;
  if (conn.provider === "google_ads") {
    const auth = await googleAuth(admin, conn, f);
    const q = (from: string, extra: string) =>
      `SELECT campaign.id, ${extra}segments.date, metrics.cost_micros, metrics.impressions, metrics.clicks FROM ${from} ` +
      `WHERE campaign.advertising_channel_type = 'SEARCH' AND segments.date BETWEEN '${since}' AND '${until}'`;
    ads = (await search<GoogleRow>(f, auth, conn.external_account_id, q("ad_group_ad", "ad_group_ad.ad.id, ")))
      .map((r) => fromGoogle(r, currency, timezone));
    campaigns = (await search<GoogleRow>(f, auth, conn.external_account_id, q("campaign", "")))
      .map((r) => fromGoogle(r, currency, timezone));
  } else {
    const token = await metaToken(admin, conn);
    const load = async (level: "ad" | "campaign") => {
      const all = await metaInsights(f, token, conn.external_account_id, level, since, until);
      const instagram = all.filter((r) => r.publisher_platform === "instagram");
      if (level === "ad") excluded = all.length - instagram.length;
      return instagram.map((r) => fromMeta(r, currency, timezone));
    };
    ads = await load("ad");
    campaigns = await load("campaign");
  }
  const { rows, divergences } = reconcile(ads, campaigns);
  // Remove a sobra "não atribuída" antiga de campanhas/dias que agora fecham.
  const current = new Set(rows.map(metricKey));
  for (const c of campaigns) {
    if (current.has(metricKey({ ...c, creative_key: "" }))) continue;
    const { error } = await admin.from("ad_metrics").delete().eq("workspace_id", workspaceId).eq("channel", c.channel)
      .eq("campaign_external_id", c.campaign_external_id).eq("day", c.day).eq("creative_key", "");
    if (error) throw new Error(error.message);
  }
  return { ...(await storeMetrics(admin, workspaceId, rows)), divergences, excluded };
}

export type Term = { term: string; campaign: string; clicks: number; impressions: number; costCents: number };
type TermRow = {
  searchTermView: { searchTerm: string }; campaign: { name: string };
  metrics: { clicks?: string; impressions?: string; costMicros?: string };
};

/** Termos de pesquisa: só o agregado que o Google disponibiliza; não é guardado. */
export async function searchTerms(admin: SupabaseClient, workspaceId: string, connectionId: string,
  since: string, until: string, f: Fetch = fetch): Promise<Term[]> {
  if (!isDay(since) || !isDay(until)) throw new Error("Período inválido.");
  const conn = await getConnection(admin, workspaceId, connectionId);
  if (!conn || conn.provider !== "google_ads" || conn.status !== "connected") throw new Error("Conta Google não conectada.");
  const rows = await search<TermRow>(f, await googleAuth(admin, conn, f), conn.external_account_id,
    "SELECT search_term_view.search_term, campaign.name, metrics.clicks, metrics.impressions, metrics.cost_micros " +
    `FROM search_term_view WHERE segments.date BETWEEN '${since}' AND '${until}' ORDER BY metrics.clicks DESC LIMIT 100`);
  return rows.map((r) => ({
    term: r.searchTermView.searchTerm, campaign: r.campaign.name, clicks: Number(r.metrics.clicks ?? 0),
    impressions: Number(r.metrics.impressions ?? 0), costCents: microsToCents(r.metrics.costMicros),
  }));
}
