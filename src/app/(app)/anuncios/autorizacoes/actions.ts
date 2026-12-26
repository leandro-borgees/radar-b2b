"use server";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { toCents } from "@/lib/format";
import { flag } from "@/lib/env";
import { adminClient } from "@/lib/supabase/admin";
import { ACTIONS, executeAdChange, monthCapEntry, reconcileAdChange, requestAdChange, requestBudgetUndo, type Action, type Change } from "@/modules/ads/executor";
import { zonedToIso } from "@/modules/crm/util";
import { emergencyReason, guardedFetch } from "@/modules/maintenance/emergency";

const PAGE = "/anuncios/autorizacoes";
const field = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function createAuthorization(f: FormData) {
  const { supabase, workspace } = await requireContext(["owner"]);
  const actions = f.getAll("actions").map(String).filter((a) => Object.hasOwn(ACTIONS, a));
  const max = toCents(field(f, "max"));
  const perDay = Number(field(f, "per_day"));
  const monthText = field(f, "month_max");
  const monthMax = monthText ? toCents(monthText) : null;
  const expires = zonedToIso(field(f, "expires"), workspace.timezone);
  const connection = field(f, "connection"), campaign = field(f, "campaign") || null;
  if (!actions.length || !connection) fail(PAGE, "Escolha a conta e ao menos uma ação.");
  if (max === null || max < 0 || !Number.isInteger(perDay) || perDay < 1 || perDay > 50) fail(PAGE, "Informe limite de verba e de 1 a 50 mudanças por dia.");
  if (!expires || Date.parse(expires) <= Date.now()) fail(PAGE, "A expiração precisa estar no futuro.");
  if (monthText && (monthMax === null || monthMax <= 0)) fail(PAGE, "Teto mensal inválido.");
  if (campaign) {
    const { data } = await supabase.from("campaigns").select("id").eq("workspace_id", workspace.id).eq("id", campaign)
      .eq("connection_id", connection).maybeSingle();
    if (!data) fail(PAGE, "A campanha não é dessa conta.");
  }
  const { error } = await supabase.from("ad_authorizations").insert({
    workspace_id: workspace.id, connection_id: connection, campaign_id: campaign,
    actions: monthMax === null ? actions : [...actions, monthCapEntry(monthMax)],
    max_daily_budget_cents: max, max_changes_per_day: perDay, expires_at: expires,
  });
  if (error) fail(PAGE, error.message);
  done(PAGE, "Autorização criada.");
}

export async function revokeAuthorization(f: FormData) {
  const { supabase, workspace } = await requireContext(["owner"]);
  const { data, error } = await supabase.from("ad_authorizations").update({ revoked_at: new Date().toISOString() })
    .eq("workspace_id", workspace.id).eq("id", field(f, "id")).select("id");
  if (error || !data?.length) fail(PAGE, error?.message ?? "Autorização não encontrada.");
  done(PAGE, "Autorização revogada.");
}

export async function requestChange(f: FormData) {
  const { workspace } = await requireContext(["owner", "media"]);
  const action = field(f, "action") as Action;
  if (!Object.hasOwn(ACTIONS, action)) fail(PAGE, "Ação inválida.");
  const change: Change = {
    authorizationId: field(f, "authorization"), campaignId: field(f, "campaign"), action,
    newDailyBudgetCents: action === "set_budget" ? toCents(field(f, "budget")) : null,
  };
  let problem = "";
  try {
    const r = await requestAdChange(adminClient(), workspace.id, change, workspace.timezone);
    problem = r.blockers.join(" ");
  } catch (e) {
    problem = message(e);
  }
  if (problem) fail(PAGE, problem);
  done(PAGE, "Pedido enviado para aprovação.");
}

export async function undoBudget(f: FormData) {
  const { workspace } = await requireContext(["owner", "media"]);
  let problem = "";
  try {
    const r = await requestBudgetUndo(adminClient(), workspace.id, field(f, "reservation"), field(f, "authorization"), workspace.timezone);
    problem = r.blockers.join(" ");
  } catch (e) {
    problem = message(e);
  }
  if (problem) fail(PAGE, problem);
  done(PAGE, "Pedido para voltar a verba anterior enviado para aprovação.");
}

export async function executeChange(f: FormData) {
  const { workspace } = await requireContext(["owner"]);
  const admin = adminClient();
  const { data } = await admin.from("approvals").select("id,content").eq("workspace_id", workspace.id)
    .eq("id", field(f, "approval")).eq("action_kind", "ads.change").maybeSingle();
  if (!data) fail(PAGE, "Pedido não encontrado.");
  const c = data!.content as Change;
  // Antes de executar, para não consumir a aprovação; o fetch confere de novo antes de cada escrita.
  // Pausar reduz gasto e continua possível durante a parada de emergência.
  const pausing = c.action === "pause";
  const stopped = pausing ? null : await emergencyReason(admin, workspace.id, "ads");
  if (stopped) fail(PAGE, stopped);
  let problem = "", notice = "";
  try {
    const r = await executeAdChange(admin, workspace.id, data!.id, {
      authorizationId: c.authorizationId, campaignId: c.campaignId, action: c.action, newDailyBudgetCents: c.newDailyBudgetCents,
      ...(c.expectedRemoteBudgetCents === undefined ? {} : { expectedRemoteBudgetCents: c.expectedRemoteBudgetCents }),
    }, { timeZone: workspace.timezone, fetch: pausing ? undefined : guardedFetch(admin, workspace.id) });
    notice = r.notice ?? "";
    if (r.status === "blocked") problem = `Nada foi enviado à plataforma. ${r.blockers.join(" ")}`;
    else if (r.status === "failed") problem = `A plataforma não aplicou a mudança. ${r.blockers.join(" ")}`;
    else if (r.status === "uncertain") problem = r.blockers.join(" ");
  } catch (e) {
    problem = message(e);
  }
  if (problem) fail(PAGE, problem);
  done(PAGE, `Mudança conferida na plataforma. ${notice}`.trim());
}

/** Só lê a plataforma; nunca reenvia a mudança. */
export async function checkChange(f: FormData) {
  const { workspace } = await requireContext(["owner"]);
  if (!flag("ALLOW_LIVE_ADS")) fail(PAGE, "Publicação real desligada (ALLOW_LIVE_ADS): não é possível ler a plataforma.");
  const admin = adminClient();
  let status = "", problem = "";
  try {
    status = await reconcileAdChange(admin, workspace.id, field(f, "id"), { fetch: guardedFetch(admin, workspace.id) });
  } catch (e) {
    problem = message(e);
  }
  if (problem) fail(PAGE, problem);
  done(PAGE, status === "applied" ? "Conferido: a mudança foi aplicada na plataforma."
    : status === "failed" ? "Conferido: a mudança não foi aplicada. A conta foi liberada."
    : "A plataforma ainda não permite confirmar. A conta continua retida; tente mais tarde.");
}
