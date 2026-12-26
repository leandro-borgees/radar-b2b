/**
 * Adaptador das mudanças em campanha publicada (pausar, reativar, verba diária).
 * Google Ads: googleAds:mutate com updateMask. Meta: POST no nó da campanha ou do conjunto.
 * Todos os valores são absolutos, então repetir a mesma mudança não acumula.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { getConnection, googleAuth, metaToken } from "./connections";
import { centsToMicros, digits, microsToCents, mutate, search } from "./google";
import type { Fetch } from "./http";
import { metaGet, metaPost } from "./meta";
import { effectiveViolations } from "./placements";

export type Target = { connectionId: string; externalId: string };
export type Desired = { action: "set_budget" | "pause" | "resume"; newDailyBudgetCents: number | null };
export type RemoteState = {
  status: "active" | "paused";
  /** Verba diária total em vigor na plataforma; null = não dá para determinar. */
  budgetCents: number | null;
  /** Impede só esta ação (verba compartilhada, vários conjuntos, posicionamento). */
  blockers: string[];
  notice?: string;
};
export type AdAdapter = {
  read: (target: Target, desired: Desired) => Promise<RemoteState>;
  /** Só depois de um `read` bem-sucedido do mesmo alvo. */
  write: (target: Target, desired: Desired) => Promise<void>;
};

export const reached = (s: RemoteState, d: Desired) =>
  d.action === "set_budget" ? s.budgetCents === d.newDailyBudgetCents : s.status === (d.action === "pause" ? "paused" : "active");

type GoogleCampaignRow = {
  campaign: { resourceName: string; status: string };
  campaignBudget?: { resourceName?: string; amountMicros?: string; explicitlyShared?: boolean };
};
type MetaBudget = { daily_budget?: string; lifetime_budget?: string };
type MetaCampaign = MetaBudget & { account_id?: string; status?: string };
type MetaAdSet = MetaBudget & { id: string; status?: string } & Record<string, unknown>;

export function providerAdapter(admin: SupabaseClient, workspaceId: string, f: Fetch = fetch): AdAdapter {
  // Preenchido pelo read: o que o write vai alterar.
  let send: ((d: Desired) => Promise<void>) | null = null;

  const connection = async (target: Target) => {
    const conn = await getConnection(admin, workspaceId, target.connectionId);
    if (!conn || conn.status !== "connected") throw new Error("Conta de anúncios não está conectada.");
    if (conn.config.currency !== "BRL") throw new Error("A conta não é em BRL (ou a moeda não foi verificada).");
    if (!/^\d+$/.test(target.externalId)) throw new Error("ID externo da campanha inválido.");
    return conn;
  };

  return {
    async read(target, desired) {
      send = null;
      const conn = await connection(target);
      const blockers: string[] = [];

      if (conn.provider === "google_ads") {
        const auth = await googleAuth(admin, conn, f);
        const account = digits(conn.external_account_id);
        const [row] = await search<GoogleCampaignRow>(f, auth, account,
          "SELECT campaign.resource_name, campaign.status, campaign_budget.resource_name, campaign_budget.amount_micros, " +
          `campaign_budget.explicitly_shared FROM campaign WHERE campaign.id = ${target.externalId}`);
        if (!row) throw new Error("Campanha não encontrada nesta conta do Google Ads.");
        if (!["ENABLED", "PAUSED"].includes(row.campaign.status)) throw new Error("Campanha removida no Google Ads.");
        const budget = row.campaignBudget;
        if (desired.action === "set_budget" && (!budget?.resourceName || budget.explicitlyShared)) {
          blockers.push("Verba compartilhada ou ausente: altere no gerenciador.");
        }
        send = async (d) => {
          const op = d.action === "set_budget"
            ? { campaignBudgetOperation: {
              update: { resourceName: budget!.resourceName, amountMicros: String(centsToMicros(d.newDailyBudgetCents!)) },
              updateMask: "amount_micros",
            } }
            : { campaignOperation: {
              update: { resourceName: row.campaign.resourceName, status: d.action === "pause" ? "PAUSED" : "ENABLED" },
              updateMask: "status",
            } };
          await mutate(f, auth, account, [op], true);
          await mutate(f, auth, account, [op], false);
        };
        return {
          status: row.campaign.status === "ENABLED" ? "active" : "paused",
          budgetCents: budget?.amountMicros ? microsToCents(budget.amountMicros) : null, blockers,
        };
      }

      const token = await metaToken(admin, conn);
      const campaign = await metaGet<MetaCampaign>(f, token, target.externalId,
        { fields: "account_id,status,daily_budget,lifetime_budget" });
      if (digits(campaign.account_id ?? "") !== digits(conn.external_account_id)) {
        throw new Error("A campanha não pertence à conta conectada na Meta.");
      }
      if (campaign.status !== "ACTIVE" && campaign.status !== "PAUSED") throw new Error("Campanha excluída ou arquivada na Meta.");
      const list = await metaGet<{ data: MetaAdSet[]; paging?: { next?: string } }>(f, token, `${target.externalId}/adsets`,
        { fields: "id,status,daily_budget,lifetime_budget,targeting,placement_soft_opt_out", limit: "100" });
      const adSets = list.data.filter((s) => s.status !== "DELETED" && s.status !== "ARCHIVED");
      const campaignBudget = Number(campaign.daily_budget ?? 0);
      const complete = !list.paging?.next && !Number(campaign.lifetime_budget ?? 0);
      const perSet = adSets.map((s) => Number(s.daily_budget ?? 0));
      const budgetCents = !complete ? null : campaignBudget
        || (perSet.length && perSet.every((v) => v > 0) ? perSet.reduce((a, b) => a + b, 0) : null);
      const budgetNode = !complete ? null : campaignBudget ? target.externalId
        : adSets.length === 1 && perSet[0] > 0 ? adSets[0].id : null;
      if (desired.action === "set_budget" && !budgetNode) {
        blockers.push("Há mais de um conjunto com verba (ou verba total): altere no gerenciador.");
      }
      // Reativar nunca pode levar a veicular fora do Instagram.
      if (desired.action === "resume") {
        if (list.paging?.next) blockers.push("Conjuntos demais para conferir o posicionamento.");
        blockers.push(...[...new Set(adSets.flatMap((s) => effectiveViolations(s)))]);
      }
      send = async (d) => {
        const r = d.action === "set_budget"
          ? await metaPost(f, token, budgetNode!, { daily_budget: String(d.newDailyBudgetCents) })
          : await metaPost(f, token, target.externalId, { status: d.action === "pause" ? "PAUSED" : "ACTIVE" });
        if (r.success === false) throw new Error("A Meta não confirmou a mudança.");
      };
      return {
        status: campaign.status === "ACTIVE" ? "active" : "paused", budgetCents, blockers,
        notice: desired.action === "resume" && adSets.some((s) => s.status === "PAUSED")
          ? "Há conjunto pausado na Meta: ele e os anúncios só veiculam depois de ativados no gerenciador." : undefined,
      };
    },
    async write(_target, desired) {
      if (!send) throw new Error("Estado remoto não lido.");
      await send(desired);
    },
  };
}
