/** Até que dia há métrica e quando foi importada, por canal e fonte. Demonstração não conta. */
import type { SupabaseClient } from "@supabase/supabase-js";

export const STALE_DAYS = 2;
export type Freshness = { channel: string; source: "api" | "file"; day: string; importedAt: string | null; stale: boolean };

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : String(d));

export async function loadFreshness(db: SupabaseClient, ws: string, today: string): Promise<Freshness[]> {
  const out: Freshness[] = [];
  for (const channel of ["google_search", "instagram"]) {
    for (const source of ["api", "file"] as const) {
      const last = async (column: "day" | "imported_at") => {
        const r = await db.from("ad_metrics").select("day,imported_at").eq("workspace_id", ws).eq("channel", channel)
          .eq("source", source).order(column, { ascending: false, nullsFirst: false }).limit(1);
        if (r.error) throw new Error(r.error.message);
        return (r.data as { day: unknown; imported_at: unknown }[])[0];
      };
      const byDay = await last("day");
      if (!byDay) continue;
      const imported = (await last("imported_at"))?.imported_at;
      const day = iso(byDay.day).slice(0, 10);
      out.push({
        channel, source, day, importedAt: imported ? iso(imported) : null,
        stale: Date.parse(today) - Date.parse(day) > STALE_DAYS * 86_400_000,
      });
    }
  }
  return out;
}
