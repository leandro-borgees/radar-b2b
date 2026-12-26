export type Origin = {
  channel: "google_ads" | "instagram_ads" | "site" | "whatsapp" | "event" | "import" | "manual" | "unknown"
    | "meta_ads" | "email" | "phone" | "linkedin" | "visit" | "referral" | "repurchase" | "partnership" | "tender" | "marketplace";
  utm_source?: string; utm_medium?: string; utm_campaign?: string; utm_content?: string; utm_term?: string;
  campaign_id?: string; connection_id?: string; account_id?: string; ad_id?: string; adgroup_id?: string; form_id?: string; landing_page?: string; landing_version?: string; landing_variant?: string; landing_kit?: string; gclid?: string; gbraid?: string; wbraid?: string; fbclid?: string; ctwa_clid?: string;
};
export type Signal = "observed_participation" | "public_request" | "confirmed_interest" | "quote_received";
export const SIGNAL_LABEL: Record<Signal, string> = {
  observed_participation: "Participação observada",
  public_request: "Pedido público explícito",
  confirmed_interest: "Interesse confirmado",
  quote_received: "Cotação recebida",
};
export const DEFAULT_STAGES = [
  { name: "Oportunidade", kind: "open" }, { name: "Contato iniciado", kind: "open" },
  { name: "Qualificada", kind: "open" }, { name: "Cotação", kind: "open" },
  { name: "Proposta enviada", kind: "open" }, { name: "Negociação", kind: "open" },
  { name: "Ganha", kind: "won" }, { name: "Perdida", kind: "lost" }, { name: "Recompra", kind: "repurchase" },
] as const;
