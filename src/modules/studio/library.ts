/** Biblioteca do estúdio: filtros e o que se sabe de cada peça. Sem medição é "sem dados", nunca zero. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { zonedToIso } from "@/modules/crm/util";
import { addDays } from "@/modules/radar/deadline";
import { missingTable } from "@/modules/seasonal/due";
import { ASSET_COLS, type AssetRow, type Metrics } from "./service";

export type LibraryRow = AssetRow & { approved_by: string | null };
export type Filters = {
  briefIds?: string[] | null; kind?: string; status?: string; q?: string; format?: string;
  rights?: keyof typeof RIGHTS | ""; approver?: string; from?: string; to?: string; measured?: boolean;
};
/** Só a nota do mockup atesta o direito; as demais (ex.: geração por IA) ainda pedem revisão. */
export const RIGHTS = { confirmado: "Direito confirmado", revisar: "Direitos a revisar", sem: "Sem direitos informados" } as const;
const CONFIRMED = "Direito de uso confirmado%";
export const FORMATS = ["1:1", "4:5", "9:16", "16:9"] as const;
const COLS = `${ASSET_COLS},approved_by`;
const REAL = ["api", "file"];

const must = <T>(r: { data: T; error: { message: string; code?: string } | null }): T => {
  if (r.error) throw Object.assign(new Error(r.error.message), { code: r.error.code });
  return r.data;
};

/** Peças com métrica: veiculação importada ou publicação informada com link rastreável. */
async function measuredIds(db: SupabaseClient, ws: string) {
  const ads = must(await db.from("ad_metrics").select("creative_key").eq("workspace_id", ws).in("source", REAL).limit(5000)) as
    { creative_key: string | null }[];
  const pubs = await db.from("piece_publications").select("asset_id,tracked_url").eq("workspace_id", ws).eq("status", "published").limit(1000);
  const published = pubs.error && missingTable(pubs.error) ? [] : must(pubs) as { asset_id: string; tracked_url: string | null }[];
  return [...new Set([...ads.map((r) => r.creative_key), ...published.filter((p) => p.tracked_url).map((p) => p.asset_id)])]
    .filter((v): v is string => /^[0-9a-f-]{36}$/.test(v ?? ""));
}

export async function loadLibrary(db: SupabaseClient, ws: string, f: Filters, o: { timezone: string; page: number; size: number }) {
  let q = db.from("creative_assets").select(COLS).eq("workspace_id", ws);
  if (f.briefIds) {
    if (!f.briefIds.length) return [];
    q = q.in("brief_id", f.briefIds);
  }
  if (f.kind) q = q.eq("kind", f.kind === "partner" ? "catalog" : f.kind);
  if (f.kind === "partner") q = q.eq("refs->>partner", "true");
  if (f.status) q = q.eq("status", f.status);
  if (f.format) q = q.eq("format", f.format);
  if (f.rights === "confirmado") q = q.like("license_note", CONFIRMED);
  if (f.rights === "revisar") q = q.not("license_note", "is", null).not("license_note", "like", CONFIRMED);
  if (f.rights === "sem") q = q.is("license_note", null);
  if (f.approver) q = q.eq("approved_by", f.approver);
  const from = f.from ? zonedToIso(`${f.from}T00:00`, o.timezone) : null;
  const to = f.to ? zonedToIso(`${addDays(f.to, 1)}T00:00`, o.timezone) : null;
  if (from) q = q.gte("created_at", from);
  if (to) q = q.lt("created_at", to);
  if (f.q) q = q.ilike("body", `%${f.q.replace(/[\\%_]/g, "\\$&")}%`);
  if (f.measured) {
    const ids = await measuredIds(db, ws);
    if (!ids.length) return [];
    q = q.in("id", ids.slice(0, 300));
  }
  // Uma linha a mais para saber se há próxima página.
  return must(await q.order("created_at", { ascending: false }).range((o.page - 1) * o.size, o.page * o.size)) as unknown as LibraryRow[];
}

/** Métricas de anúncio das peças da página; ausência = sem dados. */
export async function adMetricsOf(db: SupabaseClient, ws: string, assetIds: string[]) {
  const out = new Map<string, Metrics>();
  if (!assetIds.length) return out;
  const rows = must(await db.from("ad_metrics").select("creative_key,impressions,clicks,cost_cents").eq("workspace_id", ws)
    .in("creative_key", assetIds).in("source", REAL).limit(5000)) as { creative_key: string; impressions: number; clicks: number; cost_cents: number }[];
  for (const r of rows) {
    const t = out.get(r.creative_key) ?? { days: 0, impressions: 0, clicks: 0, costCents: 0 };
    out.set(r.creative_key, { days: t.days + 1, impressions: t.impressions + Number(r.impressions), clicks: t.clicks + Number(r.clicks), costCents: t.costCents + Number(r.cost_cents) });
  }
  return out;
}

export async function approvers(db: SupabaseClient, ws: string) {
  const rows = must(await db.from("creative_assets").select("approved_by").eq("workspace_id", ws).not("approved_by", "is", null).limit(2000)) as
    { approved_by: string }[];
  return [...new Set(rows.map((r) => r.approved_by))];
}
