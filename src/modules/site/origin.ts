import type { Origin } from "@/modules/crm/types";

export const TRACKING_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "campaign_id", "gclid", "gbraid", "wbraid", "fbclid"] as const;

/** Monta a origem apenas com as chaves conhecidas. O canal é inferido; nunca vem do cliente. */
export function parseOrigin(input: unknown): Origin {
  const source = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const tracked: Partial<Record<(typeof TRACKING_KEYS)[number], string>> = {};
  for (const k of TRACKING_KEYS) {
    const v = source[k];
    if (typeof v === "string" && v.trim()) tracked[k] = v.trim().slice(0, 200);
  }
  const src = tracked.utm_source?.toLowerCase() ?? "";
  const paid = /cpc|ppc|paid|ads/.test(tracked.utm_medium?.toLowerCase() ?? "");
  // fbclid sozinho também aparece em links orgânicos, então não prova anúncio.
  const channel: Origin["channel"] =
    tracked.gclid || tracked.gbraid || tracked.wbraid || (src === "google" && paid) ? "google_ads"
    : ["instagram", "ig", "facebook", "meta"].includes(src) && paid ? "instagram_ads"
    : "site";
  return { channel, ...tracked };
}
