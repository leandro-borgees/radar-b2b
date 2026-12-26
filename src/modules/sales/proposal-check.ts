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
import { breaches, policiesFor } from "./margin-policy";
import { COST_FIELDS, priceQuote, publicItems, type Costs } from "./pricing";
import { marginFloor } from "./quoting";

type Version = {
  id: string; quote_id: string; version: number; status: string; items: unknown; freight_cents: number; discount_cents: number;
  total_cents: number; delivery_estimate: string | null; valid_until: string; supply_confirmed: boolean;
  margin_approved_by: string | null; published_at: string | null; created_at: string;
};

const day = (d: unknown) => (d instanceof Date ? d.toISOString() : String(d)).slice(0, 10);
const COLUMNS = "id,quote_id,version,status,items,freight_cents,discount_cents,total_cents,delivery_estimate,valid_until,supply_confirmed,margin_approved_by,published_at,created_at";
const fail = (reason: string) => ({ ok: false as const, reason });
type Space = { name: string; timezone: string; commercial_rules: Record<string, number> };

/**
 * Dados completos, total coerente e margem (piso vigente) aprovada. Os motivos são internos:
 * nunca vão para o cliente. `requireFloor` só no envio automático, que não sai sem margem mínima configurada.
 */
async function priceCheck(db: SupabaseClient, ws: string, v: Version, space: Space, billedBy: string, requireFloor: boolean) {
  const items = publicItems(v.items);
  // Publicar nunca exigiu previsão de entrega: só o envio automático não sai sem ela.
  if (!billedBy?.trim() || (requireFloor && !v.delivery_estimate) || !items.length
    || items.some((i) => !i.description || i.quantity <= 0 || i.unit_price_cents <= 0)) return fail("Dados da proposta incompletos.");
  const costs = must(await db.from("quote_version_costs").select("*").eq("workspace_id", ws).eq("quote_version_id", v.id).maybeSingle()) as
    (Costs & { min_margin_bps?: number | null; needed_by?: unknown; lead_days?: number | null; pending_costs?: string[] | null }) | null;
  if (!costs) return fail("Versão sem custos.");
  const floor = await marginFloor(db, ws, items, space.commercial_rules.min_margin_bps, costs.min_margin_bps, v.quote_id);
  if (requireFloor && !(floor > 0)) return fail("Margem mínima não configurada.");
  // bigint pode vir como texto: tudo é convertido antes de somar.
  const numbers = Object.fromEntries(COST_FIELDS.map(([k]) => [k, Number(costs[k])])) as Costs;
  const priced = priceQuote({
    items, freightCents: Number(v.freight_cents), discountCents: Number(v.discount_cents), costs: numbers, minMarginBps: floor,
  });
  if (priced.total !== Number(v.total_cents)) return fail("Total gravado não confere com os itens.");
  const reasons = approvalReasons({
    priced, minMarginBps: floor, deliveryEstimate: v.delivery_estimate ? day(v.delivery_estimate) : null, neededBy: costs.needed_by ? day(costs.needed_by) : null,
    leadDays: costs.lead_days, today: today(space.timezone, new Date(v.created_at)), pending: costs.pending_costs,
  });
  // Regras por segmento, quantidade e campanha: além do piso, com alçada própria.
  const rule = breaches(await policiesFor(db, ws, v.quote_id, items), priced);
  if (rule) reasons.push(rule.reason);
  if (reasons.length && !v.margin_approved_by) return fail(`Falta aprovação da gestão: ${reasons.join("; ")}.`);
  if (rule?.approver === "owner") {
    const by = must(await db.from("memberships").select("role").eq("workspace_id", ws).eq("user_id", v.margin_approved_by!).maybeSingle()) as
      { role: string } | null;
    // Vendas só enxerga o próprio vínculo: sem a linha, vale o que o banco conferiu ao publicar (o aceite relê pelo servidor).
    if (by && by.role !== "owner") return fail(`Falta aprovação do proprietário: ${rule.reason}.`);
  }
  // Aprovação registrada (0031) com a margem dentro do piso liberou só o prazo. Aprovações antigas,
  // sem esse registro, continuam valendo.
  if (v.margin_approved_by && (priced.total === 0 || priced.marginBps < floor)) {
    const [last] = must(await db.from("audit_log").select("detail").eq("workspace_id", ws).eq("action", "margin_exception")
      .eq("entity_id", v.id).order("id", { ascending: false }).limit(1)) as { detail: { abaixo_do_piso?: boolean } }[];
    if (last?.detail?.abaixo_do_piso === false) return fail("A aprovação da gestão não cobriu margem abaixo do mínimo.");
  }
  return { ok: true as const, items, priced };
}

const loadSpace = async (db: SupabaseClient, ws: string) =>
  must(await db.from("workspaces").select("name,timezone,commercial_rules").eq("id", ws).single()) as Space;
const loadVersion = async (db: SupabaseClient, ws: string, id: string) =>
  must(await db.from("quote_versions").select(COLUMNS).eq("workspace_id", ws).eq("id", id).maybeSingle()) as Version | null;
const loadQuote = async (db: SupabaseClient, ws: string, id: string) =>
  must(await db.from("quotes").select("number,billed_by,opportunity_id").eq("workspace_id", ws).eq("id", id).single()) as
    { number: number; billed_by: string; opportunity_id: string };
/** Versões que o cliente enxerga pelo link (rascunho não conta). */
const shownVersion = async (db: SupabaseClient, ws: string, quoteId: string) =>
  (must(await db.from("quote_versions").select("id,status").eq("workspace_id", ws).eq("quote_id", quoteId)
    .in("status", ["published", "approved", "changes_requested"]).order("version", { ascending: false }).limit(1)) as
    { id: string; status: string }[])[0];

export async function proposalCheck(db: SupabaseClient, ws: string, versionId: string, now: Date, o: { requireFloor?: boolean } = {}) {
  const space = await loadSpace(db, ws);
  const v = await loadVersion(db, ws, versionId);
  if (!v || v.status !== "published" || !v.supply_confirmed) return fail("Versão não está publicada e conferida.");
  if (day(v.valid_until) < today(space.timezone, now)) return fail("Proposta vencida.");
  const latest = must(await db.from("quote_versions").select("id").eq("workspace_id", ws).eq("quote_id", v.quote_id)
    .order("version", { ascending: false }).limit(1)) as { id: string }[];
  if (latest[0]?.id !== v.id) return fail("Há versão mais nova.");
  const quote = await loadQuote(db, ws, v.quote_id);
  const opp = must(await db.from("opportunities").select("contact_id,stage_id").eq("workspace_id", ws).eq("id", quote.opportunity_id).single()) as
    { contact_id: string | null; stage_id: string };
  const stage = must(await db.from("funnel_stages").select("kind").eq("workspace_id", ws).eq("id", opp.stage_id).maybeSingle()) as { kind: string } | null;
  if (stage?.kind !== "open") return fail("Oportunidade encerrada.");
  if (await opportunityBlocked(db, ws, quote.opportunity_id)) return fail("Carteira protegida ou em triagem.");
  const price = await priceCheck(db, ws, v, space, quote.billed_by, o.requireFloor ?? true);
  if (!price.ok) return price;
  return { ok: true as const, space, v, quote, opp, priced: price.priced, day, total: price.priced.total, quoteId: v.quote_id };
}

/** Pode criar ou mandar um link desta cotação agora? Aprovada: só consulta. */
export async function linkCheck(db: SupabaseClient, ws: string, quoteId: string, now: Date) {
  const shown = await shownVersion(db, ws, quoteId);
  if (!shown) return fail("Publique uma versão primeiro.");
  if (shown.status === "changes_requested") return fail("O cliente pediu ajuste ou recusou: publique uma nova versão.");
  if (shown.status === "approved") return { ok: true as const, version: shown, validUntil: "" };
  const check = await proposalCheck(db, ws, shown.id, now, { requireFloor: false });
  return check.ok ? { ok: true as const, version: shown, validUntil: day(check.v.valid_until) } : check;
}

/**
 * Revalidação no aceite: validade, versão vigente e margem. Rascunho em preparo, etapa e carteira
 * não recusam o cliente. Versão que já não está publicada segue para o banco responder.
 */
export async function acceptanceCheck(db: SupabaseClient, ws: string, quoteId: string, versionId: string, now = new Date()) {
  const v = await loadVersion(db, ws, versionId);
  if (!v || v.quote_id !== quoteId || v.status !== "published") return { ok: true as const };
  const space = await loadSpace(db, ws);
  // Vencida ou superada: o banco devolve o motivo certo.
  if (day(v.valid_until) < today(space.timezone, now) || (await shownVersion(db, ws, quoteId))?.id !== v.id) return { ok: true as const };
  const price = await priceCheck(db, ws, v, space, (await loadQuote(db, ws, quoteId)).billed_by, false);
  return price.ok ? { ok: true as const } : price;
}
