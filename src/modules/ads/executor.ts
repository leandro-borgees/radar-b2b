/**
 * Mudanças em campanhas publicadas, sempre dentro de uma autorização e com aprovação consumida.
 * Não há adaptador de API: sem ele nada é enviado à plataforma (preparação/sandbox).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { flag } from "@/lib/env";
import { today } from "@/lib/format";
import { consumeApproval, requestApproval } from "@/modules/agents/approvals";
import { zonedToIso } from "@/modules/crm/util";

export const ACTIONS = { set_budget: "Alterar verba diária", pause: "Pausar campanha" } as const;
export type Action = keyof typeof ACTIONS;
export const ACTION_KIND = "ads.change";
export const NO_ADAPTER = "Alteração automática indisponível: não há integração conferida para mudar campanhas publicadas. Faça a mudança no gerenciador da plataforma.";

export type Change = { authorizationId: string; campaignId: string; action: Action; newDailyBudgetCents: number | null };
export type Authorization = {
  id: string; connection_id: string; campaign_id: string | null; actions: string[]; max_daily_budget_cents: number;
  max_changes_per_day: number; expires_at: string; revoked_at: string | null; created_by: string | null;
};
export type TargetCampaign = {
  id: string; connection_id: string | null; external_id: string | null; daily_budget_cents: number; status: string;
};
export type AdChange = Change & { connectionId: string; externalId: string; currentDailyBudgetCents: number };

/** Limites da autorização. `otherBudgetsCents`: verba das demais campanhas publicadas da conta. */
export function authorizationBlockers(a: Authorization, change: Change, ctx: {
  campaign: TargetCampaign; changesToday: number; otherBudgetsCents: number; now: Date;
}): string[] {
  const e: string[] = [];
  if (a.revoked_at) e.push("Autorização revogada.");
  if (Date.parse(a.expires_at) <= ctx.now.getTime()) e.push("Autorização expirada.");
  if (!a.actions.includes(change.action)) e.push("Ação não autorizada.");
  if (ctx.campaign.connection_id !== a.connection_id) e.push("A campanha não pertence à conta autorizada.");
  if (a.campaign_id && a.campaign_id !== ctx.campaign.id) e.push("Autorização vale para outra campanha.");
  if (!ctx.campaign.external_id) e.push("Campanha ainda não publicada.");
  if (ctx.changesToday >= a.max_changes_per_day) e.push("Limite de mudanças por dia atingido.");
  if (change.action === "set_budget") {
    const value = change.newDailyBudgetCents;
    if (!value || !Number.isInteger(value) || value <= 0) e.push("Informe a nova verba diária.");
    // Autorização sem campanha limita a soma das verbas diárias da conta.
    else if (value + (a.campaign_id ? 0 : ctx.otherBudgetsCents) > Number(a.max_daily_budget_cents)) {
      e.push("Verba acima do limite autorizado.");
    }
  }
  return e;
}

const must = <T>(r: { data: T; error: { message: string } | null }) => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};

/** Lê o estado atual e devolve os bloqueios. */
async function evaluate(admin: SupabaseClient, ws: string, change: Change, timeZone: string, now: Date) {
  const auth = must(await admin.from("ad_authorizations").select("*").eq("workspace_id", ws).eq("id", change.authorizationId).maybeSingle()) as Authorization | null;
  const campaign = must(await admin.from("campaigns").select("id,connection_id,external_id,daily_budget_cents,status")
    .eq("workspace_id", ws).eq("id", change.campaignId).maybeSingle()) as TargetCampaign | null;
  if (!auth || !campaign) return { blockers: ["Autorização ou campanha não encontrada."], content: null };
  const start = zonedToIso(`${today(timeZone, now)}T00:00`, timeZone)!;
  const logs = (must(await admin.from("campaign_changes").select("change").eq("workspace_id", ws).gte("created_at", start)) ?? []) as
    { change: { type?: string; authorizationId?: string } }[];
  const others = (must(await admin.from("campaigns").select("id,daily_budget_cents,external_id")
    .eq("workspace_id", ws).eq("connection_id", auth.connection_id)) ?? []) as TargetCampaign[];
  const blockers = authorizationBlockers(auth, change, {
    campaign, now,
    changesToday: logs.filter((l) => l.change.type === "ads_change_attempt" && l.change.authorizationId === auth.id).length,
    otherBudgetsCents: others.filter((c) => c.external_id && c.id !== campaign.id)
      .reduce((t, c) => t + Number(c.daily_budget_cents), 0),
  });
  const creator = auth.created_by ? must(await admin.from("memberships").select("role").eq("workspace_id", ws)
    .eq("user_id", auth.created_by).is("revoked_at", null).maybeSingle()) as { role: string } | null : null;
  if (creator?.role !== "owner") blockers.push("Quem autorizou não é mais proprietário.");
  const conn = must(await admin.from("connections").select("status").eq("workspace_id", ws).eq("id", auth.connection_id).maybeSingle()) as { status: string } | null;
  const content: AdChange = {
    ...change, connectionId: auth.connection_id, externalId: campaign.external_id ?? "",
    currentDailyBudgetCents: Number(campaign.daily_budget_cents),
    newDailyBudgetCents: change.action === "set_budget" ? change.newDailyBudgetCents : null,
  };
  return { blockers, content, connected: conn?.status === "connected" };
}

const approval = (content: AdChange) => ({
  actionKind: ACTION_KIND, subject: content.campaignId, content: content as unknown as Record<string, unknown>,
  amountCents: content.newDailyBudgetCents,
});

/** Valida os limites e pede a aprovação humana. */
export async function requestAdChange(admin: SupabaseClient, ws: string, change: Change, timeZone: string, now = new Date()) {
  const { blockers, content } = await evaluate(admin, ws, change, timeZone, now);
  if (blockers.length || !content) return { approvalId: null, blockers };
  const approvalId = await requestApproval(admin, ws, {
    ...approval(content), ttlHours: 24,
    title: `${ACTIONS[change.action]} (campanha ${content.externalId})`,
  });
  return { approvalId, blockers };
}

export type ExecuteResult = { status: "applied" | "blocked" | "failed"; blockers: string[] };

/** Revalida tudo sobre o estado atual; a aprovação só é consumida imediatamente antes do efeito. */
export async function executeAdChange(admin: SupabaseClient, ws: string, approvalId: string, change: Change, opts: {
  timeZone: string; apply?: (content: AdChange) => Promise<void>; liveAds?: boolean; now?: Date;
}): Promise<ExecuteResult> {
  const { blockers, content, connected } = await evaluate(admin, ws, change, opts.timeZone, opts.now ?? new Date());
  if (!(opts.liveAds ?? flag("ALLOW_LIVE_ADS"))) blockers.push("Publicação real desligada (ALLOW_LIVE_ADS).");
  if (content && !connected) blockers.push("Conta de anúncios não está conectada.");
  if (!opts.apply) blockers.push(NO_ADAPTER);
  const log = async (entry: Record<string, unknown>) => {
    must(await admin.from("campaign_changes").insert({ workspace_id: ws, campaign_id: change.campaignId, change: entry }));
  };
  if (!blockers.length && !await consumeApproval(admin, ws, approvalId, approval(content!))) {
    blockers.push("Aprovação ausente, expirada, já usada ou diferente do que seria executado.");
  }
  if (blockers.length) {
    if (content) await log({ type: "ads_change_blocked", authorizationId: change.authorizationId, blockers });
    return { status: "blocked", blockers };
  }
  // Registrado antes do efeito: tentativa incerta também conta na frequência.
  await log({ type: "ads_change_attempt", ...content! });
  try {
    await opts.apply!(content!);
  } catch (e) {
    const message = (e instanceof Error ? e.message : String(e)).slice(0, 500);
    await log({ type: "ads_change_error", authorizationId: change.authorizationId, message });
    return { status: "failed", blockers: [message] };
  }
  if (content!.newDailyBudgetCents) {
    must(await admin.from("campaigns").update({ daily_budget_cents: content!.newDailyBudgetCents }).eq("workspace_id", ws).eq("id", change.campaignId));
  } else {
    must(await admin.from("campaigns").update({ status: "paused" }).eq("workspace_id", ws).eq("id", change.campaignId));
  }
  return { status: "applied", blockers: [] };
}
