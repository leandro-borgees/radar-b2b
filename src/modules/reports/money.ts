/**
 * Dinheiro do mês a partir do financeiro já lançado, gasto de IA e frescor das fontes. Nada é estimado:
 * sem permissão ou sem registro, o valor vem nulo, nunca zero.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Role } from "@/lib/roles";
import { zonedToIso } from "@/modules/crm/util";
import { access, excludedQuotes } from "./data";
import { fetchAll } from "./fetch";
import { localDay } from "./metrics";
import { missingTable } from "./sales";

export type Source = { label: string; asOf: string | null; status: "ok" | "sem dados" | "sem acesso" };

export async function loadMoney(db: SupabaseClient, ws: string, role: Role, timezone: string, now = new Date()) {
  const today = localDay(now.toISOString(), timezone), from = `${today.slice(0, 7)}-01`;
  const can = access(role);

  // Base: data do lançamento no mês (não a coorte de entrada).
  let finance: { invoicedCents: number; receivedCents: number } | null = null;
  if (can.finance) {
    const rows = await fetchAll<{ quote_id: string; kind: string; amount_cents: number }>((a, b) => db.from("finance_entries")
      .select("quote_id,kind,amount_cents").eq("workspace_id", ws).in("kind", ["invoiced", "received"])
      .gte("occurred_on", from).lte("occurred_on", today).order("id").range(a, b));
    const skip = rows.length ? await excludedQuotes(db, ws) : new Set<string>();
    const sum = (kind: string) => rows.filter((r) => r.kind === kind && !skip.has(r.quote_id)).reduce((t, r) => t + Number(r.amount_cents), 0);
    finance = { invoicedCents: sum("invoiced"), receivedCents: sum("received") };
  }

  // Só o proprietário lê ai_usage. Custo em US$ (não soma com R$); chamada sem preço é contada à parte.
  let ai: { costMicros: number; calls: number; unpriced: number; tokens: number; videoMicros: number } | null = null;
  if (role === "owner") {
    const rows = await fetchAll<{ tokens: number; cost_micros: number | null }>((a, b) => db.from("ai_usage").select("tokens,cost_micros")
      .eq("workspace_id", ws).gte("created_at", zonedToIso(`${from}T00:00`, timezone)!).order("id").range(a, b));
    // Vídeo do estúdio é cobrado pelo provedor de mídia e não passa por ai_usage.
    const videos = await fetchAll<{ cost_micros: number | null }>((a, b) => db.from("creative_assets").select("cost_micros")
      .eq("workspace_id", ws).eq("provider", "runway").gte("created_at", zonedToIso(`${from}T00:00`, timezone)!).order("id").range(a, b));
    ai = {
      videoMicros: videos.reduce((t, r) => t + Number(r.cost_micros ?? 0), 0),
      costMicros: rows.reduce((t, r) => t + Number(r.cost_micros ?? 0), 0), calls: rows.length,
      unpriced: rows.filter((r) => r.cost_micros === null).length, tokens: rows.reduce((t, r) => t + Number(r.tokens), 0),
    };
  }

  const latest = async (label: string, table: string, column: string, allowed: boolean): Promise<Source> => {
    if (!allowed) return { label, asOf: null, status: "sem acesso" };
    const query = db.from(table).select(column).eq("workspace_id", ws);
    // Métrica de demonstração não conta como dado.
    const r = await (table === "ad_metrics" ? query.neq("source", "demo") : query).order(column, { ascending: false }).limit(1);
    if (r.error && !missingTable(r.error)) throw new Error(r.error.message);
    const v = (r.data as unknown as Record<string, unknown>[] | null)?.[0]?.[column];
    const asOf = v ? (v instanceof Date ? v.toISOString() : String(v)) : null;
    return { label, asOf, status: asOf ? "ok" : "sem dados" };
  };
  const freshness = await Promise.all([
    latest("Oportunidades", "opportunities", "created_at", can.pipeline),
    latest("Histórico de etapas", "activities", "occurred_at", can.pipeline),
    latest("Financeiro", "finance_entries", "created_at", can.finance),
    latest("Métricas de anúncios", "ad_metrics", "day", can.media),
  ]);

  return { month: today.slice(0, 7), finance, ai, freshness, computedAt: now.toISOString() };
}
export type Money = Awaited<ReturnType<typeof loadMoney>>;
