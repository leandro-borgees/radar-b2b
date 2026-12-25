import { sha256 } from "@/lib/crypto";
import type { Origin } from "@/modules/crm/types";
import { digits } from "./google";

export type Kind = "qualified_quote" | "sale_won";
export type Provider = "google" | "meta";
export type Identifier = { type: "gclid" | "gbraid" | "wbraid" | "ctwa_clid" | "fbc"; value: string };
export type StoredPayload = { identifier?: Identifier; currency: string; requestId?: string; attemptedAt?: string; connectionId?: string };

export const eventId = (workspaceId: string, opportunityId: string, kind: Kind) =>
  `${kind}_${sha256(`${workspaceId}:${opportunityId}:${kind}`).slice(0, 32)}`;

/**
 * Provedor conforme a origem atribuída, só com identificador de clique (sem
 * e-mail/telefone). null = origem sem anúncio: nada a registrar.
 */
export function route(origin: Origin, firstSeen: string):
  { provider: Provider; identifier?: Identifier; reason?: string } | null {
  const google = (["gclid", "gbraid", "wbraid"] as const).find((k) => origin[k]);
  const meta: Identifier | undefined = origin.ctwa_clid
    ? { type: "ctwa_clid", value: origin.ctwa_clid }
    // fbclid também vem de links orgânicos: só vale com origem em anúncio do Instagram.
    : origin.fbclid && (origin.channel === "instagram_ads" || origin.channel === "meta_ads")
      ? { type: "fbc", value: `fb.1.${Date.parse(firstSeen)}.${origin.fbclid}` }
      : undefined;
  if (origin.channel === "instagram_ads" || origin.channel === "meta_ads" || (meta && origin.channel !== "google_ads")) {
    return meta ? { provider: "meta", identifier: meta }
      : { provider: "meta", reason: "Sem ctwa_clid ou fbclid na origem." };
  }
  if (google) return { provider: "google", identifier: { type: google, value: origin[google]! } };
  if (origin.channel === "google_ads") return { provider: "google", reason: "Sem gclid, gbraid ou wbraid na origem." };
  return null;
}

/** Meta: 7 dias (documentado). Google: 90 dias (Central de Ajuda; não confirmado para o Data Manager). */
export const WINDOW_DAYS: Record<Provider, number> = { meta: 7, google: 90 };
export const withinWindow = (provider: Provider, occurredAt: string, now = Date.now()) =>
  now - Date.parse(occurredAt) < WINDOW_DAYS[provider] * 86_400_000;

export type Event = {
  event_id: string; kind: Kind; value_cents: number | null; occurred_at: string; payload: StoredPayload;
};

export function googleIngest(e: Event,
  cfg: { customerId: string; loginCustomerId?: string; conversionActionId: string }, validateOnly = false) {
  const id = e.payload.identifier;
  if (!id || !["gclid", "gbraid", "wbraid"].includes(id.type)) throw new Error("Sem identificador do Google.");
  const account = (v: string) => ({ accountType: "GOOGLE_ADS", accountId: digits(v) });
  return {
    destinations: [{
      operatingAccount: account(cfg.customerId),
      ...(cfg.loginCustomerId ? { loginAccount: account(cfg.loginCustomerId) } : {}),
      productDestinationId: cfg.conversionActionId,
    }],
    events: [{
      adIdentifiers: { [id.type]: id.value }, eventTimestamp: new Date(e.occurred_at).toISOString(),
      transactionId: e.event_id, eventSource: "OTHER",
      ...(e.value_cents !== null ? { conversionValue: e.value_cents / 100, currency: e.payload.currency } : {}),
    }],
    validateOnly,
  };
}

export function metaEvent(e: Event, wabaId?: string) {
  const id = e.payload.identifier;
  if (!id || (id.type !== "ctwa_clid" && id.type !== "fbc")) throw new Error("Sem identificador da Meta.");
  if (id.type === "ctwa_clid" && !wabaId) throw new Error("Configure o ID da conta do WhatsApp Business (WABA).");
  return {
    event_name: e.kind === "sale_won" ? "Purchase" : "QualifiedLead",
    event_time: Math.floor(Date.parse(e.occurred_at) / 1000),
    event_id: e.event_id,
    ...(id.type === "ctwa_clid"
      ? { action_source: "business_messaging", messaging_channel: "whatsapp",
          user_data: { whatsapp_business_account_id: wabaId, ctwa_clid: id.value } }
      : { action_source: "system_generated", user_data: { fbc: id.value } }),
    ...(e.value_cents !== null ? { custom_data: { currency: e.payload.currency, value: e.value_cents / 100 } } : {}),
  };
}
