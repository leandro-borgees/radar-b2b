/**
 * Campanhas que existem na conta mas não foram criadas pelo Radar. Somente leitura na plataforma: o espelho local
 * (0062) só registra o que foi visto e o que mudou; nunca entra em `campaigns` nem pode ser alterado.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { getConnection, googleAuth, metaToken } from "./connections";
import { digits, microsToCents, search } from "./google";
import type { Fetch } from "./http";
import { actId, metaGet } from "./meta";

export type ExternalCampaign = { id: string; name: string; status: string; dailyBudgetCents: number | null };

type GoogleRow = { campaign: { id: string; name: string; status: string }; campaignBudget?: { amountMicros?: string } };
type MetaRow = { id: string; name: string; status: string; daily_budget?: string };

const MAX = 1000, META_PAGES = 5;

async function readAccount(admin: SupabaseClient, ws: string, connectionId: string, f: Fetch) {
  const conn = await getConnection(admin, ws, connectionId);
  if (!conn || conn.status !== "connected") throw new Error("Conta não conectada.");
  const known = await admin.from("campaigns").select("external_id").eq("workspace_id", ws).not("external_id", "is", null).limit(1000);
  if (known.error) throw new Error(known.error.message);
  const own = new Set((known.data as { external_id: string }[]).map((c) => c.external_id));
  const currency = typeof conn.config.currency === "string" ? conn.config.currency : null;
  // Verba em outra moeda não é mostrada como real.
  const brl = currency === "BRL";
  let list: ExternalCampaign[], complete: boolean;
  if (conn.provider === "google_ads") {
    const rows = await search<GoogleRow>(f, await googleAuth(admin, conn, f), digits(conn.external_account_id),
      "SELECT campaign.id, campaign.name, campaign.status, campaign_budget.amount_micros FROM campaign " +
      `WHERE campaign.status != 'REMOVED' ORDER BY campaign.name LIMIT ${MAX}`);
    complete = rows.length < MAX;
    list = rows.map((r) => ({
      id: String(r.campaign.id), name: r.campaign.name, status: r.campaign.status === "ENABLED" ? "ativa" : "pausada",
      dailyBudgetCents: brl && r.campaignBudget?.amountMicros ? microsToCents(r.campaignBudget.amountMicros) : null,
    }));
  } else {
    const token = await metaToken(admin, conn), rows: MetaRow[] = [];
    let after = "";
    for (let page = 0; page < META_PAGES; page++) {
      const r = await metaGet<{ data: MetaRow[]; paging?: { next?: string; cursors?: { after?: string } } }>(f, token,
        `${actId(conn.external_account_id)}/campaigns`, { fields: "id,name,status,daily_budget", limit: "200", ...(after ? { after } : {}) });
      rows.push(...r.data);
      after = r.paging?.next ? r.paging.cursors?.after ?? "" : "";
      complete = !r.paging?.next;
      if (!after) break;
    }
    list = rows.filter((c) => c.status !== "DELETED" && c.status !== "ARCHIVED").map((c) => ({
      id: c.id, name: c.name, status: c.status === "ACTIVE" ? "ativa" : "pausada",
      dailyBudgetCents: brl && c.daily_budget ? Number(c.daily_budget) : null,
    }));
  }
  return { list: list.filter((c) => !own.has(c.id)), own, currency, complete: complete! };
}

export async function listExternalCampaigns(admin: SupabaseClient, ws: string, connectionId: string,
  f: Fetch = fetch): Promise<ExternalCampaign[]> {
  return (await readAccount(admin, ws, connectionId, f)).list;
}

type Mirror = { external_id: string; name: string; status: string; daily_budget_cents: number | null; currency: string | null; removed_at: string | null };

/**
 * Atualiza o espelho. Sem a migração 0062 não faz nada (e nem consulta a plataforma). O que sumiu só é marcado
 * como removido quando a listagem veio completa; campanha que passou a ser do Radar sai do espelho.
 */
export async function syncExternalCampaigns(admin: SupabaseClient, ws: string, connectionId: string,
  f: Fetch = fetch, now = new Date()) {
  const before = await admin.from("ad_external_campaigns").select("external_id,name,status,daily_budget_cents,currency,removed_at")
    .eq("workspace_id", ws).eq("connection_id", connectionId).limit(5000);
  if (before.error) {
    if (before.error.code === "42P01" || before.error.code === "PGRST205") return null;
    throw new Error(before.error.message);
  }
  const { list, own, currency, complete } = await readAccount(admin, ws, connectionId, f);
  const known = new Map((before.data as Mirror[]).map((r) => [r.external_id, r]));
  const at = now.toISOString();
  const write = async (q: PromiseLike<{ error: { message: string } | null }>) => {
    const { error } = await q;
    if (error) throw new Error(error.message);
  };
  const mine = () => admin.from("ad_external_campaigns");
  let added = 0, changed = 0, removed = 0;
  for (const c of list) {
    const old = known.get(c.id);
    const values = { name: c.name, status: c.status, currency, daily_budget_cents: c.dailyBudgetCents };
    const differs = !old || Boolean(old.removed_at) || old.name !== c.name || old.status !== c.status || old.currency !== currency
      || Number(old.daily_budget_cents ?? -1) !== (c.dailyBudgetCents ?? -1);
    if (!old) added++; else if (differs) changed++;
    await write(mine().upsert({
      workspace_id: ws, connection_id: connectionId, external_id: c.id, ...values, seen_at: at, removed_at: null, ...(differs ? { changed_at: at } : {}),
    }, { onConflict: "workspace_id,connection_id,external_id" }));
  }
  const seen = new Set(list.map((c) => c.id));
  for (const r of known.values()) {
    if (own.has(r.external_id)) await write(mine().delete().eq("workspace_id", ws).eq("connection_id", connectionId).eq("external_id", r.external_id));
    else if (complete && !seen.has(r.external_id) && !r.removed_at) {
      removed++;
      await write(mine().update({ removed_at: at, changed_at: at }).eq("workspace_id", ws).eq("connection_id", connectionId).eq("external_id", r.external_id));
    }
  }
  return { added, changed, removed, complete };
}
