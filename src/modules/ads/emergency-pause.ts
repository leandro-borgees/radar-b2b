/**
 * Pausa das campanhas no ar a pedido do proprietário, durante a parada de emergência de anúncios.
 *
 * Usa o mesmo caminho de qualquer pausa (autorização, aprovação, reserva, adaptador e conferência por
 * leitura). Só a pausa passa pela parada, porque reduz gasto: verba e reativação seguem bloqueadas.
 * O Radar publica campanhas pausadas e a ativação é feita na plataforma, então o status gravado aqui
 * não diz o que está no ar: toda campanha publicada é conferida por leitura.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { flag } from "@/lib/env";
import { covers, emergencyState } from "@/modules/maintenance/emergency";
import { providerAdapter, type Desired } from "./adapter";
import { executeAdChange, requestAdChange, type Change } from "./executor";
import type { Fetch } from "./http";
import { reconcileAdChange, RESERVATIONS, sweepReservations } from "./reservation";

export const PAUSE_AUDIT = "emergency_ad_pause";
/** Autorização criada pelo clique do proprietário: só pausa, só aquela campanha, por pouco tempo. */
const AUTHORIZATION_MS = 15 * 60_000;

export type PauseState = "paused" | "uncertain" | "failed" | "none";
export type PauseRow = {
  campaignId: string; name: string; channel: string; externalId: string | null;
  state: PauseState; detail: string | null; at: string | null;
};

export const PLATFORM_HELP: Record<string, string> = {
  google_search: "No Google Ads: Campanhas, localize a campanha pelo ID e mude o status para Pausada.",
  instagram: "No Gerenciador de Anúncios da Meta: aba Campanhas, localize pelo ID e desligue a chave da campanha.",
};

type Campaign = {
  id: string; name: string; channel: string; connection_id: string | null; external_id: string | null;
  effective_config: { partial?: { campaignId?: string } } | null;
};
type Outcome = { state: Exclude<PauseState, "none">; detail: string };
export type PauseOptions = { timeZone: string; liveAds?: boolean; fetch?: Fetch; now?: Date };

const must = <T>(r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};
const text = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);

/** Publicadas, inclusive a publicação que parou no meio depois de criar a campanha na plataforma. */
async function published(admin: SupabaseClient, ws: string) {
  const all = must(await admin.from("campaigns").select("id,name,channel,connection_id,external_id,effective_config")
    .eq("workspace_id", ws).order("created_at").order("name").limit(500)) as Campaign[];
  return all.filter((c) => c.external_id || c.effective_config?.partial?.campaignId);
}

async function stopStart(admin: SupabaseClient, ws: string) {
  const row = must(await admin.from("emergency_stops").select("started_at").eq("workspace_id", ws).maybeSingle()) as
    { started_at: string | Date | null } | null;
  return row?.started_at ? new Date(row.started_at).toISOString() : null;
}

type OpenReservation = { id: string; action: Desired["action"]; status: string };
const openFor = async (admin: SupabaseClient, ws: string, campaignId: string) =>
  must(await admin.from(RESERVATIONS).select("id,action,status").eq("workspace_id", ws).eq("campaign_id", campaignId)
    .in("status", ["reserved", "uncertain"])) as OpenReservation[];

async function pauseOne(owner: SupabaseClient, admin: SupabaseClient, ws: string, userId: string, c: Campaign,
  opts: PauseOptions): Promise<Outcome> {
  const live = opts.liveAds ?? flag("ALLOW_LIVE_ADS");
  const failed = (detail: string): Outcome => ({ state: "failed", detail });
  const uncertain = (detail: string): Outcome => ({ state: "uncertain", detail });
  if (!c.external_id) return failed("A publicação desta campanha ficou incompleta: confira na plataforma.");
  if (!c.connection_id) return failed("A campanha não está ligada a uma conta de anúncios.");
  if (!live) return failed("Publicação real desligada (ALLOW_LIVE_ADS): o Radar não lê nem altera a plataforma.");
  const now = opts.now ?? new Date();
  const change: Omit<Change, "authorizationId"> = { campaignId: c.id, action: "pause", newDailyBudgetCents: null };
  const target = { connectionId: c.connection_id, externalId: c.external_id };
  const newAdapter = () => providerAdapter(admin, ws, opts.fetch);
  const local = async () => {
    must(await admin.from("campaigns").update({ status: "paused" }).eq("workspace_id", ws).eq("id", c.id));
  };

  await sweepReservations(admin, ws, c.connection_id, now);
  let open = await openFor(admin, ws, c.id);
  if (open.some((r) => r.status === "reserved")) {
    // Pedir de novo agora revogaria a aprovação da execução em andamento.
    return uncertain("Há uma mudança desta campanha em andamento. Atualize a página e tente de novo em instantes.");
  }
  for (const r of open) await reconcileAdChange(admin, ws, r.id, { adapter: newAdapter(), liveAds: live, now });
  open = await openFor(admin, ws, c.id);

  const remote = await newAdapter().read(target, { action: "pause", newDailyBudgetCents: null });
  if (remote.status === "paused") {
    // Uma reativação enviada e sem confirmação ainda pode chegar.
    if (open.some((r) => r.action === "resume")) return uncertain("Está pausada agora, mas há uma reativação sem confirmação que ainda pode chegar.");
    await local();
    return { state: "paused", detail: "Conferido por leitura na plataforma: a campanha está pausada." };
  }
  if (open.some((r) => r.action === "pause")) {
    return uncertain("A pausa já foi enviada e ainda não foi confirmada. Nada foi reenviado.");
  }

  // Gravada com a sessão de quem clicou: o banco só aceita o proprietário.
  const auth = await owner.from("ad_authorizations").insert({
    workspace_id: ws, connection_id: c.connection_id, campaign_id: c.id, actions: ["pause"], max_daily_budget_cents: 0,
    max_changes_per_day: 1, expires_at: new Date(now.getTime() + AUTHORIZATION_MS).toISOString(), created_by: userId,
  }).select("id").single();
  if (auth.error) return failed(`Não foi possível autorizar a pausa: ${auth.error.message}`);
  const full: Change = { ...change, authorizationId: (auth.data as { id: string }).id };

  const request = await requestAdChange(admin, ws, full, opts.timeZone, now);
  if (!request.approvalId) return failed(request.blockers.join(" "));
  const { content_hash } = must(await admin.from("approvals").select("content_hash").eq("workspace_id", ws)
    .eq("id", request.approvalId).single()) as { content_hash: string };
  const decided = await owner.rpc("decide_approval", { p_id: request.approvalId, p_approve: true, p_hash: content_hash });
  if (decided.error || decided.data !== true) return failed("Não foi possível registrar a aprovação da pausa.");

  // Sem guardedFetch, de propósito: a parada não pode impedir a redução de gasto.
  const result = await executeAdChange(admin, ws, request.approvalId, full,
    { timeZone: opts.timeZone, liveAds: live, adapter: newAdapter(), now });
  if (result.status === "applied") return { state: "paused", detail: "Pausa enviada e conferida por leitura na plataforma." };
  if (result.status === "uncertain") return uncertain(result.blockers.join(" "));
  return failed(result.blockers.join(" "));
}

/**
 * Uma campanha por vez (a reserva é por conta) e uma falha não interrompe as outras. Cada resultado é
 * gravado na hora: se a execução cair no meio, repetir é seguro.
 * `owner` é o cliente com a sessão do proprietário; `admin`, o service_role.
 */
export async function pauseLiveCampaigns(owner: SupabaseClient, admin: SupabaseClient, ws: string, userId: string,
  opts: PauseOptions): Promise<PauseRow[]> {
  if (!covers((await emergencyState(admin, ws)).channels, "ads")) {
    throw new Error("Ligue a parada de emergência de anúncios antes de pausar as campanhas.");
  }
  const stop = await stopStart(admin, ws);
  return pauseEach(owner, admin, ws, userId, await published(admin, ws), opts, { action: PAUSE_AUDIT, detail: { stop } });
}

/**
 * Pausa só as campanhas informadas, fora da parada de emergência (ex.: campanha sazonal cancelada).
 * Mesmo caminho e mesma regra: sem confirmação por leitura, não é "pausada". Rascunho nunca enviado fica de fora.
 */
export async function pauseCampaigns(owner: SupabaseClient, admin: SupabaseClient, ws: string, userId: string,
  campaignIds: string[], opts: PauseOptions): Promise<PauseRow[]> {
  const list = (await published(admin, ws)).filter((c) => campaignIds.includes(c.id));
  return pauseEach(owner, admin, ws, userId, list, opts, { action: "campaign_pause", detail: {} });
}

/** Uma por vez; o registro de auditoria separa a pausa da parada das demais. */
async function pauseEach(owner: SupabaseClient, admin: SupabaseClient, ws: string, userId: string, list: Campaign[],
  opts: PauseOptions, audit: { action: string; detail: Record<string, unknown> }): Promise<PauseRow[]> {
  const results: PauseRow[] = [];
  for (const c of list) {
    let outcome: Outcome;
    try {
      outcome = await pauseOne(owner, admin, ws, userId, c, opts);
    } catch (e) {
      console.error(e);
      // Reserva ainda aberta quer dizer que o envio pode ter acontecido.
      const sent = await openFor(admin, ws, c.id).then((r) => r.length > 0).catch(() => true);
      outcome = sent
        ? { state: "uncertain", detail: `Resultado não confirmado. ${text(e)}` }
        : { state: "failed", detail: `Não foi possível conferir ou pausar: ${text(e)}` };
    }
    const externalId = c.external_id ?? c.effective_config?.partial?.campaignId ?? null;
    // Falha ao registrar não pode deixar as próximas campanhas gastando.
    try {
      must(await admin.from("audit_log").insert({
        workspace_id: ws, actor_id: userId, action: audit.action, entity: "campaigns", entity_id: c.id,
        detail: { ...outcome, ...audit.detail, at: new Date().toISOString() },
      }));
    } catch (e) {
      console.error(e);
    }
    results.push({ campaignId: c.id, name: c.name, channel: c.channel, externalId, ...outcome, at: new Date().toISOString() });
  }
  return results;
}

/**
 * Situação para a tela, sem chamar a plataforma. Vale o resultado desta parada, corrigido pelas
 * reservas (que só o servidor grava): conferência posterior ou reativação mudam o que se mostra.
 */
export async function pauseStatus(admin: SupabaseClient, ws: string): Promise<PauseRow[]> {
  const campaigns = await published(admin, ws);
  if (!campaigns.length) return [];
  const stop = await stopStart(admin, ws);
  const ids = campaigns.map((c) => c.id);
  const logs = must(await admin.from("audit_log").select("entity_id,detail").eq("workspace_id", ws).eq("action", PAUSE_AUDIT)
    .in("entity_id", ids).order("created_at", { ascending: false }).order("id", { ascending: false }).limit(1000)) as
    { entity_id: string; detail: Partial<Outcome> & { stop?: string; at?: string } }[];
  const reservations = must(await admin.from(RESERVATIONS).select("campaign_id,action,status,resolved_at").eq("workspace_id", ws)
    .in("campaign_id", ids).order("created_at", { ascending: false }).limit(1000)) as
    { campaign_id: string; action: Desired["action"]; status: string; resolved_at: string | Date | null }[];

  return campaigns.map((c) => {
    const base = {
      campaignId: c.id, name: c.name, channel: c.channel, externalId: c.external_id ?? c.effective_config?.partial?.campaignId ?? null,
    };
    const none: PauseRow = { ...base, state: "none", detail: null, at: null };
    const found = logs.find((l) => l.entity_id === c.id && l.detail.stop === stop)?.detail;
    const entry: PauseRow = found?.state && found.at ? { ...base, state: found.state, detail: found.detail ?? null, at: found.at } : none;
    const own = reservations.filter((r) => r.campaign_id === c.id && r.action !== "set_budget");
    if (own.some((r) => r.status === "uncertain" || r.status === "reserved")) {
      return { ...entry, state: "uncertain", detail: entry.state === "uncertain" ? entry.detail : "Há uma mudança sem confirmação nesta campanha." };
    }
    // Vale a evidência mais nova: o registro desta parada ou uma reserva encerrada depois dele (ou depois do início dela).
    const since = Date.parse(entry.at ?? stop ?? "");
    const time = (r: (typeof own)[number]) => (r.resolved_at ? new Date(r.resolved_at).getTime() : NaN);
    const [last] = own.filter((r) => time(r) > since && (r.status === "applied" || (r.action === "pause" && r.status === "failed")))
      .sort((a, b) => time(b) - time(a));
    if (!last) return entry;
    if (last.action === "resume") return { ...none, detail: "Reativada pelo Radar depois da última conferência." };
    const at = new Date(time(last)).toISOString();
    return last.status === "applied"
      ? { ...base, state: "paused", detail: "Confirmada por leitura na plataforma.", at }
      : { ...base, state: "failed", detail: "Conferido: a plataforma não aplicou a pausa. Tente de novo.", at };
  });
}
