/** Carrega métricas, termos e leads e grava as recomendações. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { today } from "@/lib/format";
import { marginOutlook } from "@/modules/kits/margin-outlook";
import { fetchAll } from "@/modules/reports/fetch";
import { loadExclusions } from "@/modules/reports/sales";
import { fillCampaigns } from "./account";
import { loadFunnel } from "./funnel";
import { propose, type CampaignInfo } from "./proposals";
import { LIMITS, recommend, type MetricRow, type Recommendation, type TermRow } from "./recommend";

const AD_CHANNEL: Record<string, string> = { google_ads: "google_search", instagram_ads: "instagram", meta_ads: "instagram" };

export async function analyze(db: SupabaseClient, workspaceId: string, timeZone: string, now = new Date()) {
  const since = today(timeZone, new Date(now.getTime() - (LIMITS.windowDays - 1) * 86_400_000));
  const table = (name: string, cols: string) => db.from(name).select(cols).eq("workspace_id", workspaceId);
  const metrics = await fetchAll<MetricRow & { day: string }>((a, b) => table("ad_metrics",
    "channel,campaign_external_id,creative_key,day,currency,source,cost_cents,impressions,clicks").gte("day", since).order("id").range(a, b));
  const terms = await fetchAll<TermRow>((a, b) => table("ad_search_terms",
    "campaign_external_id,term,cost_cents,clicks,conversions,source").gte("day", since).order("id").range(a, b));
  const opps = await fillCampaigns(db, workspaceId, await fetchAll<{ id: string; attributed_origin: { channel?: string; campaign_id?: string; ad_id?: string } | null }>((a, b) =>
    table("opportunities", "id,attributed_origin").gte("created_at", `${since}T00:00:00Z`).order("id").range(a, b)));
  const campaigns = await fetchAll<Omit<CampaignInfo, "external_id"> & { external_id: string | null }>((a, b) =>
    table("campaigns", "external_id,name,channel,daily_budget_cents,spec").order("id").range(a, b));
  const leads = new Map<string, number>();
  const gaps = new Set<string>();
  // Teste, simulação e duplicata não contam como lead.
  const { ids: excluded } = await loadExclusions(db, workspaceId);
  for (const o of opps.filter((x) => !excluded.has(x.id))) {
    const id = o.attributed_origin?.campaign_id;
    const channel = AD_CHANNEL[o.attributed_origin?.channel ?? ""];
    if (id) leads.set(id, (leads.get(id) ?? 0) + 1);
    else if (channel) gaps.add(channel);
  }
  const names = new Map(campaigns.flatMap((c) => (c.external_id ? [[c.external_id, c.name] as const] : [])));
  // A página de destino é julgada só pelo funil, que sabe quando o lead veio de formulário da plataforma.
  const list = recommend({ metrics, terms, leads, names, gaps }).filter((r) => r.kind !== "landing_page");
  const pieces = await table("creative_assets", "id").in("kind", ["ad_text", "post", "banner"]).in("status", ["approved", "exported"]).limit(1);
  if (pieces.error) throw new Error(pieces.error.message);
  // Etapas depois do clique (CRM até o pedido), lidas antes: verba só se propõe olhando a margem.
  const funnel = await loadFunnel(db, workspaceId, "owner", { from: since, to: today(timeZone, now) }, timeZone, "first", now);
  const outlook = await marginOutlook(db, workspaceId);
  list.push(...propose({
    margin: {
      label: outlook.label, blocked: outlook.blocked,
      losing: new Set(funnel.rows.filter((r) => r.diagnoses.some((d) => d.kind === "margin")).map((r) => r.campaign)),
    },
    metrics, terms, leads, gaps, hasPiece: !!pieces.data?.length, today: today(timeZone, now),
    campaigns: campaigns.flatMap((c) => (c.external_id ? [{ ...c, external_id: c.external_id }] : [])),
  }));
  // Os diagnósticos do funil entram na mesma lista: o que fica de fora é removido ao salvar.
  for (const row of funnel.rows) {
    for (const d of row.diagnoses) {
      // Amostra e falta de rastreamento já saem das regras de mídia acima.
      if (d.kind === "sample" || d.kind === "tracking") continue;
      list.push({
        kind: d.kind, campaignExternalId: row.campaign, title: `${names.get(row.campaign) ?? row.campaign}: ${d.title}`,
        evidence: { campaign: row.campaign, ...d.evidence }, window_days: LIMITS.windowDays, sample_size: d.sample,
        risk: d.risk, confidence: d.confidence, dedupe_key: `${d.kind}:${row.campaign}:`,
      });
    }
  }
  return list;
}

/**
 * Item aberto é atualizado ou removido quando deixa de valer; o que a pessoa já
 * aceitou ou descartou não é reaberto. Exige cliente do servidor ou de dono/mídia.
 */
export async function saveRecommendations(db: SupabaseClient, workspaceId: string, list: Recommendation[]) {
  const table = () => db.from("ad_recommendations");
  const existing = await fetchAll<{ id: string; dedupe_key: string; status: string; kind: string }>((a, b) =>
    table().select("id,dedupe_key,status,kind").eq("workspace_id", workspaceId).order("id").range(a, b));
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
    // Público vem de outra consulta (audience.ts), que cuida dos próprios itens.
    if (e.status === "open" && e.kind !== "audience" && !current.has(e.dedupe_key)) must(await table().delete().eq("workspace_id", workspaceId).eq("id", e.id));
  }
  return { created, total: list.length };
}
