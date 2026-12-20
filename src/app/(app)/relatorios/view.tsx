import { Card } from "@/components/ui";
import { brl } from "@/lib/format";

export const money = (v: number | null) => (v === null ? "—" : brl(v));
export const percent = (v: number | null) => (v === null ? "—" : `${Math.round(v * 100)}%`);
export const CHANNEL: Record<string, string> = {
  google_search: "Google Pesquisa", instagram: "Instagram", google_ads: "Google Ads", instagram_ads: "Instagram Ads",
  site: "Site", whatsapp: "WhatsApp", event: "Evento", import: "Importação", manual: "Manual", unknown: "Sem atribuição",
};
export function Stat({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
  return (
    <Card>
      <p className="text-sm text-stone-600">{label}</p>
      <p className="text-2xl font-semibold">{value}</p>
      {hint && <p className="text-xs text-stone-600">{hint}</p>}
    </Card>
  );
}
