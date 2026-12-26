/**
 * Sugestão de público por idade (só Meta), com dado lido na hora. Nada muda na campanha: a sugestão é
 * testar um rascunho novo, que passa pela aprovação de verba. Cliques não são pedidos.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { getConnection, metaToken } from "./connections";
import type { Fetch } from "./http";
import { actId, metaGet } from "./meta";
import { LIMITS, type Recommendation } from "./recommend";
import { instagramSpecSchema } from "./spec";

export const AUDIENCE = { ctrRatio: 1.5 };
export type AgeRow = { campaign_id: string; age: string; impressions?: string; clicks?: string };

const pct = (v: number) => `${(v * 100).toFixed(2).replace(".", ",")}%`;

export function proposeAudience(rows: AgeRow[], campaigns: { external_id: string; name: string; spec: unknown }[]): Recommendation[] {
  return campaigns.flatMap((c) => {
    const ages = rows.filter((r) => r.campaign_id === c.external_id && /^(\d{2}-\d{2}|65\+)$/.test(r.age))
      .map((r) => ({ age: r.age, imp: Number(r.impressions ?? 0), clicks: Number(r.clicks ?? 0) }))
      .filter((r) => r.imp >= LIMITS.creativeImpressions).map((r) => ({ ...r, ctr: r.clicks / r.imp })).sort((a, b) => b.ctr - a.ctr);
    const best = ages[0], worst = ages.at(-1);
    if (!worst || ages.length < 2 || best.clicks < LIMITS.termClicks || best.ctr < worst.ctr * AUDIENCE.ctrRatio) return [];
    const spec = instagramSpecSchema.safeParse(c.spec).data;
    return [{
      kind: "audience", campaignExternalId: c.external_id, title: `${c.name}: testar um público focado em ${best.age} anos`,
      evidence: {
        antes: spec ? `público de ${spec.ageMin} a ${spec.ageMax} anos` : "público atual",
        depois: `cópia em rascunho com foco em ${best.age} anos`, cliques_melhor_faixa: pct(best.ctr),
        faixa_mais_fraca: `${worst.age}: ${pct(worst.ctr)}`, hipotese: "essa faixa se interessa mais pelo anúncio",
        limite: "cliques não são pedidos; confira os leads antes de excluir faixas",
      },
      window_days: LIMITS.windowDays, sample_size: best.imp + worst.imp, risk: "low" as const, confidence: "low" as const,
      dedupe_key: `audience:${c.external_id}:`,
    }];
  });
}

/** Consulta a Meta e grava as sugestões desta conta. Exige cliente do servidor. */
export async function analyzeAgeAudience(admin: SupabaseClient, ws: string, connectionId: string, since: string, until: string,
  f: Fetch = fetch) {
  const conn = await getConnection(admin, ws, connectionId);
  if (!conn || conn.provider !== "instagram_ads" || conn.status !== "connected") throw new Error("Conta Meta não conectada.");
  const own = await admin.from("campaigns").select("id,external_id,name,spec").eq("workspace_id", ws)
    .eq("connection_id", connectionId).eq("channel", "instagram").not("external_id", "is", null).limit(500);
  if (own.error) throw new Error(own.error.message);
  const campaigns = own.data as { id: string; external_id: string; name: string; spec: unknown }[];
  if (!campaigns.length) return { total: 0 };
  const token = await metaToken(admin, conn);
  const rows: AgeRow[] = [];
  let after = "";
  for (let page = 0; page < 50; page++) {
    const r: { data: AgeRow[]; paging?: { cursors?: { after?: string }; next?: string } } =
      await metaGet(f, token, `${actId(conn.external_account_id)}/insights`, {
        level: "campaign", breakdowns: "age", time_range: JSON.stringify({ since, until }), limit: "500",
        fields: "campaign_id,impressions,clicks", ...(after ? { after } : {}),
      });
    rows.push(...r.data);
    after = r.paging?.cursors?.after ?? "";
    if (!r.paging?.next || !after) break;
    if (page === 49) throw new Error("Período grande demais: reduza o intervalo.");
  }
  const list = proposeAudience(rows, campaigns);
  const table = () => admin.from("ad_recommendations");
  const existing = await table().select("id,dedupe_key,status,campaign_id").eq("workspace_id", ws).eq("kind", "audience").limit(1000);
  if (existing.error) throw new Error(existing.error.message);
  const old = existing.data as { id: string; dedupe_key: string; status: string; campaign_id: string | null }[];
  const must = (r: { error: { message: string } | null }) => { if (r.error) throw new Error(r.error.message); };
  for (const { campaignExternalId, ...r } of list) {
    const row = { ...r, campaign_id: campaigns.find((c) => c.external_id === campaignExternalId)!.id };
    const found = old.find((o) => o.dedupe_key === r.dedupe_key);
    if (!found) must(await table().insert({ ...row, workspace_id: ws }));
    else if (found.status === "open") must(await table().update(row).eq("workspace_id", ws).eq("id", found.id));
  }
  const current = new Set(list.map((r) => r.dedupe_key));
  for (const o of old) {
    if (o.status === "open" && !current.has(o.dedupe_key) && campaigns.some((c) => c.id === o.campaign_id)) {
      must(await table().delete().eq("workspace_id", ws).eq("id", o.id));
    }
  }
  return { total: list.length };
}
