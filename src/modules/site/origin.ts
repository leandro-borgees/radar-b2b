import { parseOrigin } from "@/lib/catalog-url";

export const TRACKING_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "campaign_id", "gclid", "gbraid", "wbraid", "fbclid"] as const;

export { parseOrigin };
