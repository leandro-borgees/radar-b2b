import { IndicatorCard } from "@/components/ui";
import { brl } from "@/lib/format";

export const money = (v: number | null) => (v === null ? "—" : brl(v));
export const percent = (v: number | null) => (v === null ? "—" : `${Math.round(v * 100)}%`);
export const CHANNEL: Record<string, string> = {
  google_search: "Google Pesquisa", instagram: "Instagram", google_ads: "Google Ads", instagram_ads: "Instagram Ads",
  site: "Site", whatsapp: "WhatsApp", event: "Evento", import: "Importação", manual: "Manual", unknown: "Sem atribuição",
};
export const Stat = IndicatorCard;
