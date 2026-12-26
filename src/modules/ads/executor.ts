/**
 * Mudanças em campanhas publicadas, sempre dentro de uma autorização e com aprovação consumida.
 * O estado remoto é lido e revalidado antes do efeito e conferido depois (adapter.ts).
 * Uma mudança por vez em cada conta (reservation.ts): limites são conferidos com a conta reservada.
 * Sem ALLOW_LIVE_ADS nada é lido nem enviado à plataforma.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { flag } from "@/lib/env";
import { brl, today } from "@/lib/format";
import { consumeApproval, requestApproval } from "@/modules/agents/approvals";
import { zonedToIso } from "@/modules/crm/util";
import { fetchAll } from "@/modules/reports/fetch";
import { providerAdapter, reached, type AdAdapter, type RemoteState } from "./adapter";
import { adText, type PostCheck } from "./check";
import type { Channel } from "./spec";
import { pieceBlockers } from "./studio-piece";
import { checkContent, RULES } from "@/modules/quality/rules";
import { ProviderError, type Fetch } from "./http";
import { discard, openUncertain, reconcileAdChange, reserve, RESERVATIONS, settle } from "./reservation";

export { reconcileAdChange } from "./reservation";

export const ACTIONS = { set_budget: "Alterar verba diária", pause: "Pausar campanha", resume: "Reativar campanha" } as const;
export type Action = keyof typeof ACTIONS;
export const ACTION_KIND = "ads.change";

export type Change = {
  authorizationId: string; campaignId: string; action: Action; newDailyBudgetCents: number | null;
  /** Só no desfazer: a verba que a plataforma precisa mostrar para a mudança ser enviada. */
  expectedRemoteBudgetCents?: number;
};
export type Authorization = {
  id: string; connection_id: string; campaign_id: string | null; actions: string[]; max_daily_budget_cents: number;
  max_changes_per_day: number; expires_at: string; revoked_at: string | null; created_by: string | null;
};
export type TargetCampaign = {
  id: string; connection_id: string | null; external_id: string | null; daily_budget_cents: number; status: string;
};
export type AdChange = Change & { connectionId: string; externalId: string; currentDailyBudgetCents: number };

/**
 * Teto mensal da autorização. Sem coluna própria (migração adiada): vai em `actions` como
 * "month_cap:<centavos>", que não coincide com nenhuma ação.
 */
const CAP = "month_cap:";
export const monthCapEntry = (cents: number) => `${CAP}${cents}`;
export function monthlyCapCents(actions: string[]): number | null {
  const found = actions.find((a) => a.startsWith(CAP));
  return found ? Number(found.slice(CAP.length)) : null;
}

/** Gasto do mês por campanha: o já importado e quantos dias encerrados ele cobre. */
export type MonthSpend = {
  daysInMonth: number;
  campaigns: { id: string; dailyCents: number; spentCents: number; coveredDays: number; pastUncoveredDays?: number }[];
};
/**
 * Projeção conservadora: dia sem métrica importada (inclusive hoje) conta pela verba diária cheia.
 * Em dia passado sem métrica vale a maior verba entre a atual e a nova.
 */
export const projectedMonthCents = (m: MonthSpend, campaignId: string, dailyCents: number) =>
  m.campaigns.reduce((t, c) => {
    const daily = c.id === campaignId ? dailyCents : c.dailyCents;
    const past = c.pastUncoveredDays ?? 0;
    return t + c.spentCents + daily * (m.daysInMonth - c.coveredDays - past) + Math.max(daily, c.dailyCents) * past;
  }, 0);

/** Limites da autorização. `otherBudgetsCents`: verba das demais campanhas publicadas da conta. */
export function authorizationBlockers(a: Authorization, change: Change, ctx: {
  campaign: TargetCampaign; changesToday: number; otherBudgetsCents: number; now: Date; month?: MonthSpend | null;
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
  if (change.action === "resume") {
    // Reativar volta a gastar: a verba em vigor precisa caber no limite.
    const value = Number(ctx.campaign.daily_budget_cents);
    if (!(value > 0) || value + (a.campaign_id ? 0 : ctx.otherBudgetsCents) > Number(a.max_daily_budget_cents)) {
      e.push("Verba da campanha acima do limite autorizado.");
    }
  }
  const cap = monthlyCapCents(a.actions);
  const daily = change.action === "set_budget" ? change.newDailyBudgetCents
    : change.action === "resume" ? Number(ctx.campaign.daily_budget_cents) : null;
  // Pausar nunca é bloqueado pelo teto.
  if (cap !== null && change.action !== "pause" && daily) {
    if (!ctx.month) e.push("Não foi possível conferir o teto mensal.");
    else {
      const projected = projectedMonthCents(ctx.month, ctx.campaign.id, daily);
      if (!(projected <= cap)) {
        e.push(`Projeção do mês (${brl(projected)}) acima do teto mensal (${brl(cap)}). Dias sem métrica importada contam pela verba diária cheia.`);
      }
    }
  }
  return e;
}

const must = <T>(r: { data: T; error: { message: string } | null }) => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};

/** Dia importado antes de terminar (ou sem data de importação) está incompleto e não conta como encerrado. */
async function monthSpend(admin: SupabaseClient, ws: string, targets: TargetCampaign[], day: string,
  timeZone: string): Promise<MonthSpend> {
  const ids = targets.flatMap((c) => c.external_id ?? []);
  type M = {
    campaign_external_id: string; day: string; cost_cents: number; currency: string; source: string;
    timezone: string; imported_at: string | null;
  };
  const rows = ids.length ? await fetchAll<M>((a, b) => admin.from("ad_metrics")
    .select("campaign_external_id,day,cost_cents,currency,source,timezone,imported_at").eq("workspace_id", ws).in("campaign_external_id", ids)
    .gte("day", `${day.slice(0, 7)}-01`).lt("day", day).order("id").range(a, b)) : [];
  const real = rows.filter((r) => r.currency === "BRL" && r.source !== "demo");
  const dayOf = (r: M) => new Date(r.day).toISOString().slice(0, 10);
  const complete = (r: M) => {
    const next = new Date(Date.parse(`${dayOf(r)}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    return Boolean(r.imported_at) && Date.parse(r.imported_at!) >= Date.parse(zonedToIso(`${next}T00:00`, r.timezone || timeZone)!);
  };
  return {
    daysInMonth: new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 0)).getUTCDate(),
    campaigns: targets.map((c) => {
      const own = real.filter((r) => r.campaign_external_id === c.external_id);
      const daily = Number(c.daily_budget_cents);
      const byDay = new Map<string, { cents: number; complete: boolean }>();
      for (const r of own) {
        const d = byDay.get(dayOf(r)) ?? { cents: 0, complete: true };
        byDay.set(dayOf(r), { cents: d.cents + Number(r.cost_cents), complete: d.complete && complete(r) });
      }
      const days = [...byDay.values()];
      const coveredDays = days.filter((d) => d.complete).length;
      return {
        id: c.id, dailyCents: daily, coveredDays, pastUncoveredDays: Number(day.slice(8, 10)) - 1 - coveredDays,
        // Dia incompleto entra pela verba cheia; o que já passou dela também é somado.
        spentCents: days.reduce((t, d) => t + (d.complete ? d.cents : Math.max(0, d.cents - daily)), 0),
      };
    }),
  };
}

/** Lê o estado atual e devolve os bloqueios. */
async function evaluate(admin: SupabaseClient, ws: string, change: Change, timeZone: string, now: Date) {
  const auth = must(await admin.from("ad_authorizations").select("*").eq("workspace_id", ws).eq("id", change.authorizationId).maybeSingle()) as Authorization | null;
  const campaign = must(await admin.from("campaigns").select("id,connection_id,external_id,daily_budget_cents,status,channel,spec,effective_config")
    .eq("workspace_id", ws).eq("id", change.campaignId).maybeSingle()) as TargetCampaign | null;
  if (!auth || !campaign) return { blockers: ["Autorização ou campanha não encontrada."], content: null };
  const start = zonedToIso(`${today(timeZone, now)}T00:00`, timeZone)!;
  const logs = (must(await admin.from("campaign_changes").select("change").eq("workspace_id", ws).gte("created_at", start)) ?? []) as
    { change: { type?: string; authorizationId?: string } }[];
  // Só o servidor escreve nas reservas; o histórico pode ser editado por quem cuida de mídia.
  const attempts = await admin.from(RESERVATIONS).select("id").eq("workspace_id", ws)
    .eq("authorization_id", auth.id).gte("attempted_at", start);
  const others = (must(await admin.from("campaigns").select("id,daily_budget_cents,external_id")
    .eq("workspace_id", ws).eq("connection_id", auth.connection_id)) ?? []) as TargetCampaign[];
  // Autorização de uma campanha só soma ela; sem campanha, a conta inteira.
  const targets = [campaign, ...(auth.campaign_id ? [] : others.filter((c) => c.external_id && c.id !== campaign.id))];
  const ctx = {
    campaign, now,
    month: monthlyCapCents(auth.actions) === null ? null : await monthSpend(admin, ws, targets, today(timeZone, now), timeZone),
    changesToday: Math.max(attempts.data?.length ?? 0,
      logs.filter((l) => l.change.type === "ads_change_attempt" && l.change.authorizationId === auth.id).length),
    otherBudgetsCents: others.filter((c) => c.external_id && c.id !== campaign.id)
      .reduce((t, c) => t + Number(c.daily_budget_cents), 0),
  };
  const blockers = authorizationBlockers(auth, change, ctx);
  if (attempts.error) blockers.push("Não foi possível conferir as reservas (migração 0027 aplicada?).");
  const creator = auth.created_by ? must(await admin.from("memberships").select("role").eq("workspace_id", ws)
    .eq("user_id", auth.created_by).is("revoked_at", null).maybeSingle()) as { role: string } | null : null;
  if (creator?.role !== "owner") blockers.push("Quem autorizou não é mais proprietário.");
  const full = campaign as TargetCampaign & { channel: Channel; spec: unknown; effective_config: { postCheck?: PostCheck } | null };
  // Pausar nunca é bloqueado.
  if (change.action !== "pause" && full.effective_config?.postCheck?.status === "divergente") {
    blockers.push("A plataforma diverge do pedido. Confira no gerenciador e refaça a conferência na tela da campanha.");
  }
  if (change.action === "resume") {
    // Reativar volta a publicar o texto: regra crítica e peça retirada seguram.
    const studio = await pieceBlockers(admin, ws, full.spec);
    blockers.push(...studio);
    const text = adText(full.channel, full.spec);
    const hard = checkContent(text, { origin: "human", trustedHosts: [] }).filter((f) => f.severity === "hard");
    blockers.push(...hard.map((f) => `${RULES[f.rule][0]}: ${f.fix}`));
  }
  const conn = must(await admin.from("connections").select("status").eq("workspace_id", ws).eq("id", auth.connection_id).maybeSingle()) as { status: string } | null;
  const content: AdChange = {
    ...change, connectionId: auth.connection_id, externalId: campaign.external_id ?? "",
    currentDailyBudgetCents: Number(campaign.daily_budget_cents),
    newDailyBudgetCents: change.action === "set_budget" ? change.newDailyBudgetCents : null,
  };
  return {
    blockers, content, connected: conn?.status === "connected",
    // Mesmos limites, com a verba que está de fato na plataforma.
    withBudget: (cents: number) => authorizationBlockers(auth, change, { ...ctx, campaign: { ...campaign, daily_budget_cents: cents } }),
  };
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

/**
 * Desfazer é um novo pedido de verba com o valor anterior: passa pelos mesmos limites, teto mensal,
 * frequência diária e aprovação. Só vale para a última mudança aplicada da campanha, se nada mudou depois.
 */
export async function requestBudgetUndo(admin: SupabaseClient, ws: string, reservationId: string, authorizationId: string,
  timeZone: string, now = new Date()) {
  const no = (reason: string) => ({ approvalId: null, blockers: [reason] });
  const found = must(await admin.from(RESERVATIONS)
    .select("id,campaign_id,action,status,new_daily_budget_cents,previous_daily_budget_cents")
    .eq("workspace_id", ws).eq("id", reservationId).maybeSingle()) as BudgetRow | null;
  if (!found || found.action !== "set_budget" || found.status !== "applied") return no("Mudança de verba aplicada não encontrada.");
  const before = Number(found.previous_daily_budget_cents ?? 0), after = Number(found.new_daily_budget_cents);
  if (!(before > 0) || before === after) return no("Não há verba anterior registrada para voltar.");
  const last = must(await admin.from(RESERVATIONS).select("id").eq("workspace_id", ws).eq("campaign_id", found.campaign_id)
    .eq("action", "set_budget").eq("status", "applied").order("attempted_at", { ascending: false }).limit(1)) as { id: string }[];
  const campaign = must(await admin.from("campaigns").select("daily_budget_cents").eq("workspace_id", ws)
    .eq("id", found.campaign_id).maybeSingle()) as { daily_budget_cents: number } | null;
  if (last[0]?.id !== found.id || Number(campaign?.daily_budget_cents) !== after) {
    return no("A verba mudou depois desta alteração: não há o que desfazer com segurança.");
  }
  return requestAdChange(admin, ws, {
    authorizationId, campaignId: found.campaign_id, action: "set_budget",
    newDailyBudgetCents: before, expectedRemoteBudgetCents: after,
  }, timeZone, now);
}
type BudgetRow = {
  id: string; campaign_id: string; action: string; status: string;
  new_daily_budget_cents: number | null; previous_daily_budget_cents: number | null;
};

export type ExecuteResult = { status: "applied" | "blocked" | "failed" | "uncertain"; blockers: string[]; notice?: string };

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);
/** 4xx (menos tempo esgotado e excesso de chamadas) é recusa: nada mudou. */
const refused = (e: unknown) => e instanceof ProviderError && e.status >= 400 && e.status < 500 && ![408, 429].includes(e.status);

type ExecuteOptions = {
  timeZone: string; apply?: (content: AdChange) => Promise<void>; adapter?: AdAdapter; fetch?: Fetch; liveAds?: boolean; now?: Date;
};

/**
 * Reserva a conta, revalida tudo sobre o estado atual e só então consome a aprovação e envia.
 * Resultado incerto mantém a reserva e nunca é reenviado.
 */
export async function executeAdChange(admin: SupabaseClient, ws: string, approvalId: string, change: Change,
  opts: ExecuteOptions): Promise<ExecuteResult> {
  const now = opts.now ?? new Date();
  const live = opts.liveAds ?? flag("ALLOW_LIVE_ADS");
  const log = async (entry: Record<string, unknown>) => {
    must(await admin.from("campaign_changes").insert({ workspace_id: ws, campaign_id: change.campaignId, change: entry }));
  };
  const auth = must(await admin.from("ad_authorizations").select("connection_id").eq("workspace_id", ws)
    .eq("id", change.authorizationId).maybeSingle()) as { connection_id: string } | null;
  const campaign = must(await admin.from("campaigns").select("external_id").eq("workspace_id", ws)
    .eq("id", change.campaignId).maybeSingle()) as { external_id: string | null } | null;
  if (!auth || !campaign) return { status: "blocked", blockers: ["Autorização ou campanha não encontrada."] };

  const reservation = await reserve(admin, ws, {
    connection_id: auth.connection_id, authorization_id: change.authorizationId, campaign_id: change.campaignId,
    approval_id: approvalId, action: change.action, external_id: campaign.external_id ?? "",
    new_daily_budget_cents: change.action === "set_budget" ? change.newDailyBudgetCents : null,
  }, now);
  if ("blocker" in reservation) {
    await log({ type: "ads_change_blocked", authorizationId: change.authorizationId, blockers: [reservation.blocker] });
    return { status: "blocked", blockers: [reservation.blocker] };
  }

  // `apply` substitui o adaptador inteiro (sem leitura remota).
  const adapter = opts.apply ? null : opts.adapter ?? providerAdapter(admin, ws, opts.fetch);
  // Enquanto nada foi enviado, a reserva é descartada na saída; depois disso, só um resultado a encerra.
  let sent = false, settled = false;
  const finish = async (status: "applied" | "failed" | "uncertain", note?: string) => {
    await settle(admin, ws, reservation.id, status, note);
    settled = true;
  };
  try {
    // Mudança anterior sem confirmação segura a conta; pausar continua liberado.
    let held = false;
    if (change.action !== "pause") {
      for (const open of await openUncertain(admin, ws, auth.connection_id)) {
        const result = adapter
          ? await reconcileAdChange(admin, ws, open.id, { adapter, liveAds: live, now }) : "uncertain";
        held ||= result === "uncertain";
      }
    }

    const { blockers, content, connected, withBudget } = await evaluate(admin, ws, change, opts.timeZone, now);
    if (held) blockers.push("Há uma mudança anterior sem resultado confirmado nesta conta. Confira no gerenciador.");
    if (!live) blockers.push("Publicação real desligada (ALLOW_LIVE_ADS).");
    if (content && !connected) blockers.push("Conta de anúncios não está conectada.");
    let remote: RemoteState | null = null;
    if (adapter && content && !blockers.length) {
      try {
        remote = await adapter.read(content, content);
        blockers.push(...remote.blockers);
        if (content.expectedRemoteBudgetCents !== undefined && remote.budgetCents !== content.expectedRemoteBudgetCents
          && !reached(remote, content)) {
          blockers.push("A verba na plataforma mudou depois da mudança que seria desfeita. Confira no gerenciador.");
        }
        if (content.action === "resume") {
          if (remote.budgetCents === null) blockers.push("Não foi possível determinar a verba em vigor na plataforma.");
          else blockers.push(...withBudget!(remote.budgetCents));
        }
      } catch (e) {
        blockers.push(`Não foi possível conferir a campanha na plataforma: ${errorText(e)}`);
      }
    }
    if (!blockers.length) {
      // A leitura remota demora: revogação e validade são conferidas de novo antes do efeito.
      const current = must(await admin.from("ad_authorizations").select("revoked_at,expires_at").eq("workspace_id", ws)
        .eq("id", change.authorizationId).maybeSingle()) as { revoked_at: string | null; expires_at: string } | null;
      if (!current || current.revoked_at) blockers.push("Autorização revogada.");
      else if (new Date(current.expires_at).getTime() <= (opts.now ?? new Date()).getTime()) blockers.push("Autorização expirada.");
    }
    if (!blockers.length && !await consumeApproval(admin, ws, approvalId, approval(content!))) {
      blockers.push("Aprovação ausente, expirada, já usada ou diferente do que seria executado.");
    }
    if (!blockers.length) {
      // Se a reserva sumiu (tratada como abandonada), nada é enviado.
      const marked = must(await admin.from(RESERVATIONS).update({
        attempted_at: now.toISOString(), external_id: content!.externalId,
        previous_daily_budget_cents: remote ? remote.budgetCents : content!.currentDailyBudgetCents,
      }).eq("workspace_id", ws).eq("id", reservation.id).eq("status", "reserved").select("id")) as unknown[] | null;
      if (!marked?.length) blockers.push("A reserva da mudança expirou. Tente de novo.");
    }
    if (blockers.length) {
      if (content) await log({ type: "ads_change_blocked", authorizationId: change.authorizationId, blockers });
      return { status: "blocked", blockers };
    }
    // Registrado antes do efeito: tentativa incerta também conta na frequência.
    await log({ type: "ads_change_attempt", ...content! });
    sent = true;
    const fail = async (status: "failed" | "uncertain", message: string): Promise<ExecuteResult> => {
      await finish(status, message);
      await log({ type: status === "failed" ? "ads_change_error" : "ads_change_uncertain", authorizationId: change.authorizationId, message });
      return { status, blockers: [message] };
    };
    const unconfirmed = (problem: unknown) => fail("uncertain",
      `Resultado não confirmado; confira no gerenciador antes de pedir outra mudança.${problem ? ` ${errorText(problem)}` : ""}`);
    let notice = remote?.notice;
    if (!adapter) {
      try {
        await opts.apply!(content!);
      } catch (e) {
        return await (refused(e) ? fail("failed", errorText(e)) : unconfirmed(e));
      }
    } else if (reached(remote!, content!)) {
      notice = ["A plataforma já estava assim; nada foi enviado.", notice].filter(Boolean).join(" ");
    } else {
      let problem: unknown = null;
      try {
        await adapter.write(content!, content!);
      } catch (e) {
        if (refused(e)) return await fail("failed", errorText(e));
        problem = e;
      }
      // Reconciliação: quem diz o que aconteceu é a leitura, não a resposta do envio.
      const after = await adapter.read(content!, content!).catch(() => null);
      if (!after || !reached(after, content!)) return await unconfirmed(problem);
    }
    const patch = content!.action === "set_budget"
      ? { daily_budget_cents: content!.newDailyBudgetCents }
      : { status: content!.action === "pause" ? "paused" : "active" };
    must(await admin.from("campaigns").update(patch).eq("workspace_id", ws).eq("id", change.campaignId));
    await finish("applied");
    await log({ type: "ads_change_applied", authorizationId: change.authorizationId, action: content!.action, notice });
    return { status: "applied", blockers: [], notice };
  } finally {
    // Falha ao limpar não esconde o erro original: a reserva segue retida e a varredura a trata.
    if (!sent) await discard(admin, ws, reservation.id).catch(() => {});
    else if (!settled) await settle(admin, ws, reservation.id, "uncertain", "Execução interrompida.").catch(() => {});
  }
}
