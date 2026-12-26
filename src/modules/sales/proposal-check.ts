/**
 * Condições para uma versão publicada sair: conferida, válida, mais nova, oportunidade aberta,
 * dados completos, total coerente e margem aprovada. Usado no envio automático e, de novo,
 * pelo fiscal de qualidade em qualquer envio ou repetição.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { today } from "@/lib/format";
import { opportunityBlocked } from "@/modules/crm/protection";
import { must } from "@/modules/whatsapp/context";
import { approvalReasons } from "./briefing";
import { COST_FIELDS, priceQuote, publicItems, type Costs } from "./pricing";
import { marginFloor } from "./quoting";

type Version = {
  id: string; quote_id: string; version: number; status: string; items: unknown; freight_cents: number; discount_cents: number;
  total_cents: number; delivery_estimate: string | null; valid_until: string; supply_confirmed: boolean;
  margin_approved_by: string | null; published_at: string | null; created_at: string;
};

export async function proposalCheck(db: SupabaseClient, ws: string, versionId: string, now: Date) {
  const fail = (reason: string) => ({ ok: false as const, reason });
  const space = must(await db.from("workspaces").select("name,timezone,commercial_rules").eq("id", ws).single()) as
    { name: string; timezone: string; commercial_rules: Record<string, number> };
  const v = must(await db.from("quote_versions").select("id,quote_id,version,status,items,freight_cents,discount_cents,total_cents,delivery_estimate,valid_until,supply_confirmed,margin_approved_by,published_at,created_at")
    .eq("workspace_id", ws).eq("id", versionId).maybeSingle()) as Version | null;
  if (!v || v.status !== "published" || !v.supply_confirmed) return fail("Versão não está publicada e conferida.");
  const day = (d: unknown) => (d instanceof Date ? d.toISOString() : String(d)).slice(0, 10);
  if (day(v.valid_until) < today(space.timezone, now)) return fail("Proposta vencida.");
  const latest = must(await db.from("quote_versions").select("id").eq("workspace_id", ws).eq("quote_id", v.quote_id)
    .order("version", { ascending: false }).limit(1)) as { id: string }[];
  if (latest[0]?.id !== v.id) return fail("Há versão mais nova.");
  const quote = must(await db.from("quotes").select("number,billed_by,opportunity_id").eq("workspace_id", ws).eq("id", v.quote_id).single()) as
    { number: number; billed_by: string; opportunity_id: string };
  const opp = must(await db.from("opportunities").select("contact_id,stage_id").eq("workspace_id", ws).eq("id", quote.opportunity_id).single()) as
    { contact_id: string | null; stage_id: string };
  const stage = must(await db.from("funnel_stages").select("kind").eq("workspace_id", ws).eq("id", opp.stage_id).maybeSingle()) as { kind: string } | null;
  if (stage?.kind !== "open") return fail("Oportunidade encerrada.");
  if (await opportunityBlocked(db, ws, quote.opportunity_id)) return fail("Carteira protegida ou em triagem.");

  const items = publicItems(v.items);
  if (!quote.billed_by?.trim() || !v.delivery_estimate || !items.length
    || items.some((i) => !i.description || i.quantity <= 0 || i.unit_price_cents <= 0)) return fail("Dados da proposta incompletos.");
  const costs = must(await db.from("quote_version_costs").select("*").eq("workspace_id", ws).eq("quote_version_id", v.id).maybeSingle()) as
    (Costs & { min_margin_bps?: number | null; needed_by?: unknown; lead_days?: number | null; pending_costs?: string[] | null }) | null;
  if (!costs) return fail("Versão sem custos.");
  const floor = await marginFloor(db, ws, items, space.commercial_rules.min_margin_bps, costs.min_margin_bps);
  if (!(floor > 0)) return fail("Margem mínima não configurada.");
  // bigint pode vir como texto: tudo é convertido antes de somar.
  const numbers = Object.fromEntries(COST_FIELDS.map(([k]) => [k, Number(costs[k])])) as Costs;
  const priced = priceQuote({
    items, freightCents: Number(v.freight_cents), discountCents: Number(v.discount_cents), costs: numbers, minMarginBps: floor,
  });
  if (priced.total !== Number(v.total_cents)) return fail("Total gravado não confere com os itens.");
  const reasons = approvalReasons({
    priced, minMarginBps: floor, deliveryEstimate: day(v.delivery_estimate), neededBy: costs.needed_by ? day(costs.needed_by) : null,
    leadDays: costs.lead_days, today: today(space.timezone, new Date(v.created_at)), pending: costs.pending_costs,
  });
  if (reasons.length && !v.margin_approved_by) return fail(`Falta aprovação da gestão: ${reasons.join("; ")}.`);

  return { ok: true as const, space, v, quote, opp, priced, day, total: priced.total, quoteId: v.quote_id };
}
