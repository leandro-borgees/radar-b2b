import type { SupabaseClient } from "@supabase/supabase-js";
import type { Origin } from "@/modules/crm/types";
import { resolveConnection, type AccountOrigin } from "./account";
import { conversionBlock } from "./consent";
import { eventId, route, withinWindow, type Kind } from "./conversion-payloads";

type Input = { workspaceId: string; opportunityId: string; kind: Kind };

/**
 * CONTRATO (dono: frente de anúncios). Idempotente por oportunidade e tipo.
 * Nunca lança: a mudança de etapa do CRM já foi gravada e não pode falhar aqui.
 */
export async function queueConversion(admin: SupabaseClient, input: Input): Promise<void> {
  try {
    await register(admin, input);
  } catch (e) {
    console.error(JSON.stringify({
      level: "error", conversion: input.kind, opportunity: input.opportunityId,
      message: e instanceof Error ? e.message : String(e),
    }));
  }
}

async function register(admin: SupabaseClient, input: Input) {
  const { workspaceId, opportunityId, kind } = input;
  const opp = await admin.from("opportunities").select("attributed_origin, qualified_at, won_at, created_at")
    .eq("workspace_id", workspaceId).eq("id", opportunityId).maybeSingle();
  if (opp.error) throw new Error(opp.error.message);
  const occurredAt: string | null = opp.data ? (kind === "sale_won" ? opp.data.won_at : opp.data.qualified_at) : null;
  if (!opp.data || !occurredAt) return; // só cotação qualificada e venda fechada

  const prior = await admin.from("conversion_events").select("id, status")
    .eq("workspace_id", workspaceId).eq("opportunity_id", opportunityId).eq("kind", kind);
  if (prior.error) throw new Error(prior.error.message);
  if (prior.data?.some((p) => p.status !== "skipped")) return;

  const target = route((opp.data.attributed_origin ?? { channel: "unknown" }) as Origin, opp.data.created_at);
  if (!target) return;

  let value: number | null = null;
  if (kind === "sale_won") {
    const quotes = await admin.from("quotes").select("id").eq("workspace_id", workspaceId).eq("opportunity_id", opportunityId);
    if (quotes.error) throw new Error(quotes.error.message);
    if (quotes.data?.length) {
      // Só a aprovação mais recente: somar propostas alternativas inflaria o valor.
      const versions = await admin.from("quote_versions").select("total_cents").eq("workspace_id", workspaceId)
        .in("quote_id", quotes.data.map((q) => q.id)).eq("status", "approved")
        .order("created_at", { ascending: false }).limit(1);
      if (versions.error) throw new Error(versions.error.message);
      if (versions.data?.length) value = Number(versions.data[0].total_cents);
    }
  }
  // A conta fica presa ao evento: o envio nunca escolhe outra.
  const account = target.reason ? null : await resolveConnection(admin, workspaceId, target.provider,
    opp.data.attributed_origin as AccountOrigin);
  const reason = target.reason
    ?? await conversionBlock(admin, workspaceId, opportunityId)
    ?? (target.provider === "meta" && kind === "sale_won" && value === null
      ? "Venda sem valor aprovado; Purchase exige valor." : undefined)
    ?? (withinWindow(target.provider, occurredAt) ? undefined : "Fora da janela de envio do provedor.");

  const row = {
    workspace_id: workspaceId, opportunity_id: opportunityId, provider: target.provider, kind,
    event_id: eventId(workspaceId, opportunityId, kind), value_cents: value, occurred_at: occurredAt,
    payload: { identifier: target.identifier, currency: "BRL", ...(account?.conn ? { connectionId: account.conn.id } : {}) },
    status: reason ? "skipped" : "pending", detail: reason ?? null,
  };
  // Um "skipped" anterior é reavaliado (ex.: identificador chegou depois); os demais nunca são sobrescritos.
  const stale = prior.data?.find((p) => p.status === "skipped");
  const { error } = stale
    ? await admin.from("conversion_events").update(row).eq("workspace_id", workspaceId).eq("id", stale.id).eq("status", "skipped")
    : await admin.from("conversion_events").upsert(row, { onConflict: "workspace_id,provider,event_id", ignoreDuplicates: true });
  if (error && error.code !== "23505") throw new Error(error.message);
}
