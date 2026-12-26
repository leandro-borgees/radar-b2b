/** Campanhas que existem na conta mas não foram criadas pelo Radar. Somente leitura: nada é gravado. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { getConnection, googleAuth, metaToken } from "./connections";
import { digits, microsToCents, search } from "./google";
import type { Fetch } from "./http";
import { actId, metaGet } from "./meta";

export type ExternalCampaign = { id: string; name: string; status: string; dailyBudgetCents: number | null };

type GoogleRow = { campaign: { id: string; name: string; status: string }; campaignBudget?: { amountMicros?: string } };
type MetaRow = { id: string; name: string; status: string; daily_budget?: string };

export async function listExternalCampaigns(admin: SupabaseClient, ws: string, connectionId: string,
  f: Fetch = fetch): Promise<ExternalCampaign[]> {
  const conn = await getConnection(admin, ws, connectionId);
  if (!conn || conn.status !== "connected") throw new Error("Conta não conectada.");
  const known = await admin.from("campaigns").select("external_id").eq("workspace_id", ws).not("external_id", "is", null).limit(1000);
  if (known.error) throw new Error(known.error.message);
  const own = new Set((known.data as { external_id: string }[]).map((c) => c.external_id));
  // Verba em outra moeda não é mostrada como real.
  const brl = conn.config.currency === "BRL";
  let list: ExternalCampaign[];
  if (conn.provider === "google_ads") {
    const rows = await search<GoogleRow>(f, await googleAuth(admin, conn, f), digits(conn.external_account_id),
      "SELECT campaign.id, campaign.name, campaign.status, campaign_budget.amount_micros FROM campaign " +
      "WHERE campaign.status != 'REMOVED' ORDER BY campaign.name LIMIT 200");
    list = rows.map((r) => ({
      id: String(r.campaign.id), name: r.campaign.name, status: r.campaign.status === "ENABLED" ? "ativa" : "pausada",
      dailyBudgetCents: brl && r.campaignBudget?.amountMicros ? microsToCents(r.campaignBudget.amountMicros) : null,
    }));
  } else {
    // ponytail: só a primeira página (200); paginar se alguma conta passar disso.
    const r = await metaGet<{ data: MetaRow[] }>(f, await metaToken(admin, conn), `${actId(conn.external_account_id)}/campaigns`,
      { fields: "id,name,status,daily_budget", limit: "200" });
    list = r.data.filter((c) => c.status !== "DELETED" && c.status !== "ARCHIVED").map((c) => ({
      id: c.id, name: c.name, status: c.status === "ACTIVE" ? "ativa" : "pausada",
      dailyBudgetCents: brl && c.daily_budget ? Number(c.daily_budget) : null,
    }));
  }
  return list.filter((c) => !own.has(c.id));
}
