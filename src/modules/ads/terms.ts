/** Importação de termos de pesquisa por arquivo. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { toCents } from "@/lib/format";
import { csvCells } from "./metrics";

export type SearchTerm = {
  campaign_external_id: string; term: string; day: string; cost_cents: number; clicks: number; conversions: number; source: "file";
};

/** Colunas: data; campanha_id; termo; custo; cliques; conversoes. Repetidos no arquivo (vários grupos) são somados. */
export function parseTermsCsv(text: string) {
  const [head = [], ...body] = csvCells(text);
  const names = head.map((h) => h.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, ""));
  const missing = ["data", "campanha_id", "termo", "custo", "cliques", "conversoes"].filter((n) => !names.includes(n));
  const rows = new Map<string, SearchTerm>();
  const errors: string[] = [];
  if (missing.length) return { rows: [] as SearchTerm[], errors: [`Colunas ausentes: ${missing.join(", ")}`] };
  body.forEach((r, i) => {
    const get = (n: string) => (r[names.indexOf(n)] ?? "").trim();
    const br = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(get("data"));
    const day = br ? `${br[3]}-${br[2]}-${br[1]}` : get("data");
    const date = /^\d{4}-\d{2}-\d{2}$/.test(day) ? new Date(`${day}T00:00:00Z`) : null;
    const cost = toCents(get("custo"));
    const conversions = Number(get("conversoes").replace(",", ".") || "x");
    const campaign = get("campanha_id"), term = get("termo").toLowerCase().slice(0, 300);
    if (!date || Number.isNaN(date.getTime()) || !date.toISOString().startsWith(day) || !campaign || !term ||
      cost === null || !/^\d+$/.test(get("cliques")) || !(conversions >= 0)) {
      errors.push(`Linha ${i + 2}: valores inválidos.`);
      return;
    }
    const key = JSON.stringify([campaign, term, day]);
    const p = rows.get(key);
    rows.set(key, {
      campaign_external_id: campaign, term, day, source: "file", cost_cents: cost + (p?.cost_cents ?? 0),
      clicks: Number(get("cliques")) + (p?.clicks ?? 0), conversions: conversions + (p?.conversions ?? 0),
    });
  });
  return { rows: [...rows.values()], errors };
}

/** Reimportar substitui; dia já vindo da API não é sobrescrito. */
export async function storeTerms(db: SupabaseClient, workspaceId: string, rows: SearchTerm[]) {
  let written = 0, skipped = 0;
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200);
    const api = await db.from("ad_search_terms").select("campaign_external_id,term,day").eq("workspace_id", workspaceId)
      .eq("source", "api").in("term", chunk.map((r) => r.term)).in("day", chunk.map((r) => r.day));
    if (api.error) throw new Error(api.error.message);
    const taken = new Set((api.data ?? []).map((r) => JSON.stringify([r.campaign_external_id, r.term, r.day])));
    const keep = chunk.filter((r) => !taken.has(JSON.stringify([r.campaign_external_id, r.term, r.day])));
    skipped += chunk.length - keep.length;
    if (!keep.length) continue;
    const { error } = await db.from("ad_search_terms").upsert(keep.map((r) => ({ ...r, workspace_id: workspaceId })),
      { onConflict: "workspace_id,campaign_external_id,term,day" });
    if (error) throw new Error(error.message);
    written += keep.length;
  }
  return { written, skipped };
}
