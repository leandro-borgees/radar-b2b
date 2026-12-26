/**
 * Reserva durável de uma conta de anúncios (migração 0027). Só uma mudança por vez em cada conta:
 * quem reserva confere os limites com o estado já gravado pelas anteriores.
 * Sem a tabela, ou com qualquer erro ao reservar, nada é enviado.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { flag } from "@/lib/env";
import { providerAdapter, reached, type AdAdapter, type Desired } from "./adapter";
import type { Fetch } from "./http";

export const RESERVATIONS = "ad_budget_reservations";
/** Depois disto a execução que reservou não está mais viva, e um envio atrasado já teria aparecido. */
export const GRACE_MS = 15 * 60_000;

export type Reservation = {
  id: string; connection_id: string; campaign_id: string; action: Desired["action"]; external_id: string;
  new_daily_budget_cents: number | null; status: "reserved" | "applied" | "failed" | "uncertain"; attempted_at: string | null;
};

const check = (r: { error: { message: string } | null }) => {
  if (r.error) throw new Error(r.error.message);
};

/** Reserva abandonada: sem tentativa de envio é apagada; com tentativa vira incerta. Nunca é liberada só pelo tempo. */
export async function sweepReservations(admin: SupabaseClient, ws: string, connectionId: string, now: Date) {
  const cutoff = new Date(now.getTime() - GRACE_MS).toISOString();
  check(await admin.from(RESERVATIONS).delete().eq("workspace_id", ws).eq("connection_id", connectionId)
    .eq("status", "reserved").is("attempted_at", null).lt("created_at", cutoff));
  check(await admin.from(RESERVATIONS).update({ status: "uncertain" }).eq("workspace_id", ws)
    .eq("connection_id", connectionId).eq("status", "reserved").lt("attempted_at", cutoff));
}

export async function reserve(admin: SupabaseClient, ws: string, row: {
  connection_id: string; authorization_id: string; campaign_id: string; approval_id: string; action: Desired["action"];
  external_id: string; new_daily_budget_cents: number | null;
}, now: Date): Promise<{ id: string } | { blocker: string }> {
  try {
    await sweepReservations(admin, ws, row.connection_id, now);
    const r = await admin.from(RESERVATIONS).insert({ workspace_id: ws, ...row }).select("id").single();
    if (r.error?.code === "23505") {
      return { blocker: "Há outra mudança em andamento nesta conta, ou esta aprovação já foi executada." };
    }
    check(r);
    return { id: (r.data as { id: string }).id };
  } catch (e) {
    return { blocker: `Não foi possível reservar a mudança (a migração 0027 está aplicada?): ${(e as Error).message}` };
  }
}

export async function settle(admin: SupabaseClient, ws: string, id: string,
  status: "applied" | "failed" | "uncertain", note?: string) {
  check(await admin.from(RESERVATIONS)
    .update({ status, note: note ?? null, resolved_at: status === "uncertain" ? null : new Date().toISOString() })
    .eq("workspace_id", ws).eq("id", id));
}

/** Só quando nada foi enviado. */
export async function discard(admin: SupabaseClient, ws: string, id: string) {
  check(await admin.from(RESERVATIONS).delete().eq("workspace_id", ws).eq("id", id));
}

export async function openUncertain(admin: SupabaseClient, ws: string, connectionId: string) {
  const r = await admin.from(RESERVATIONS).select("*").eq("workspace_id", ws)
    .eq("connection_id", connectionId).eq("status", "uncertain");
  check(r);
  return (r.data ?? []) as Reservation[];
}

/**
 * Confere pela leitura o que houve com uma mudança incerta. Nunca envia nada.
 * Alvo alcançado: aplicada. Não alcançado: continua retida durante o prazo (o envio pode chegar
 * atrasado) e depois é encerrada com o que a plataforma mostra.
 */
export async function reconcileAdChange(admin: SupabaseClient, ws: string, reservationId: string, opts: {
  adapter?: AdAdapter; fetch?: Fetch; liveAds?: boolean; now?: Date;
} = {}): Promise<Reservation["status"]> {
  const found = await admin.from(RESERVATIONS).select("*").eq("workspace_id", ws).eq("id", reservationId).maybeSingle();
  check(found);
  const row = found.data as Reservation | null;
  if (!row) throw new Error("Reserva não encontrada.");
  if (row.status !== "uncertain" || !(opts.liveAds ?? flag("ALLOW_LIVE_ADS"))) return row.status;

  const target = { connectionId: row.connection_id, externalId: row.external_id };
  const desired: Desired = {
    action: row.action,
    newDailyBudgetCents: row.new_daily_budget_cents === null ? null : Number(row.new_daily_budget_cents),
  };
  const adapter = opts.adapter ?? providerAdapter(admin, ws, opts.fetch);
  const remote = await adapter.read(target, desired).catch(() => null);
  if (!remote) return "uncertain";
  const done = reached(remote, desired);
  const age = (opts.now ?? new Date()).getTime() - Date.parse(row.attempted_at ?? "");
  if (!done && (!(age >= GRACE_MS) || (row.action === "set_budget" && remote.budgetCents === null))) return "uncertain";

  const status = done ? "applied" : "failed";
  const closed = await admin.rpc("settle_uncertain_ad_change", {
    p_ws: ws, p_id: row.id, p_status: status, p_budget: remote.budgetCents, p_campaign_status: remote.status,
  });
  check(closed);
  // Outra execução encerrou antes: o que foi lido aqui está velho e não é gravado.
  if (closed.data !== true) {
    const now = await admin.from(RESERVATIONS).select("status").eq("workspace_id", ws).eq("id", row.id).maybeSingle();
    check(now);
    return (now.data as Reservation | null)?.status ?? "uncertain";
  }
  check(await admin.from("campaign_changes").insert({
    workspace_id: ws, campaign_id: row.campaign_id,
    change: { type: "ads_change_reconciled", action: row.action, result: status },
  }));
  return status;
}
