/**
 * Possível perda de receita: proposta publicada perto de vencer e negócio com dinheiro na mesa parado.
 * Só identificadores; usado pelos alertas e pelo briefing, para os dois contarem a mesma coisa.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { today } from "@/lib/format";
import { STAGNANT_DAYS } from "@/modules/crm/queue";
import { chunks, fetchAll } from "@/modules/reports/fetch";

export const EXPIRING_DAYS = 3;
const DAY = 86_400_000;

export async function revenueRisk(db: SupabaseClient, ws: string, timeZone: string, now = new Date()) {
  const day = today(timeZone, now);
  const until = new Date(Date.parse(`${day}T00:00:00Z`) + EXPIRING_DAYS * DAY).toISOString().slice(0, 10);
  const opps = await fetchAll<{ id: string; created_at: string; estimated_value_cents: number | null }>((a, b) => db.from("opportunities")
    .select("id,created_at,estimated_value_cents").eq("workspace_id", ws).is("won_at", null).is("loss_reason", null).order("id").range(a, b));
  const quotes: { id: string; opportunity_id: string }[] = [];
  for (const part of chunks(opps.map((o) => o.id)))
    quotes.push(...await fetchAll<{ id: string; opportunity_id: string }>((a, b) => db.from("quotes").select("id,opportunity_id")
      .eq("workspace_id", ws).in("opportunity_id", part).order("id").range(a, b)));
  // Só a última versão publicada de cada cotação vale: a anterior não "vence" de novo.
  const latest = new Map<string, { version: number; validUntil: string | null }>();
  for (const part of chunks(quotes.map((q) => q.id)))
    for (const v of await fetchAll<{ id: string; quote_id: string; version: number; valid_until: string | Date | null }>((a, b) => db.from("quote_versions")
      .select("id,quote_id,version,valid_until").eq("workspace_id", ws).eq("status", "published").in("quote_id", part).order("id").range(a, b)))
      if (v.version > (latest.get(v.quote_id)?.version ?? 0))
        latest.set(v.quote_id, { version: v.version, validUntil: v.valid_until ? new Date(v.valid_until).toISOString().slice(0, 10) : null });

  const proposed = new Set<string>();
  const expiring = new Map<string, string>();
  for (const q of quotes) {
    const until_ = latest.get(q.id)?.validUntil;
    if (!latest.has(q.id)) continue;
    proposed.add(q.opportunity_id);
    if (until_ && until_ >= day && until_ <= until) expiring.set(q.opportunity_id, until_);
  }
  const atStake = opps.filter((o) => proposed.has(o.id) || Number(o.estimated_value_cents ?? 0) > 0);
  // Basta a atividade recente: este cálculo roda a cada minuto, sem ler o histórico inteiro.
  const cut = now.getTime() - STAGNANT_DAYS * DAY;
  const old = atStake.filter((o) => new Date(o.created_at).getTime() < cut);
  const active = new Set<string>();
  for (const part of chunks(old.map((o) => o.id)))
    for (const a of await fetchAll<{ id: string; opportunity_id: string }>((from, to) => db.from("activities")
      .select("id,opportunity_id").eq("workspace_id", ws).in("opportunity_id", part).gte("occurred_at", new Date(cut).toISOString()).order("id").range(from, to)))
      active.add(a.opportunity_id);
  const stalled = new Set(old.filter((o) => !active.has(o.id)).map((o) => o.id));
  return { expiring, stalled, ids: [...new Set([...expiring.keys(), ...stalled])] };
}
