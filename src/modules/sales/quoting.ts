/** Grava a opção escolhida como rascunho do fluxo existente e relê o piso de margem das versões. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { floorBps, type Option } from "./briefing";
import { addDays, type Item } from "./pricing";

export async function createOptionVersion(db: SupabaseClient, o: {
  workspaceId: string; opportunityId: string; billedBy: string; option: Option; neededBy: string | null;
  freightCents: number; discountCents: number; today: string; quoteDays: number;
}): Promise<{ quoteId: string; versionId: string } | { error: string; quoteId?: string }> {
  const ws = o.workspaceId;
  // Só reaproveita o orçamento de mesmo faturamento e ainda não aprovado; senão abre outro.
  const existing = await db.from("quotes").select("id").eq("workspace_id", ws).eq("opportunity_id", o.opportunityId).eq("billed_by", o.billedBy)
    .order("number", { ascending: false }).limit(1).maybeSingle();
  if (existing.error) return { error: existing.error.message };
  let quoteId = existing.data?.id as string | undefined;
  let version = 1;
  if (quoteId) {
    const last = await db.from("quote_versions").select("version,status").eq("workspace_id", ws).eq("quote_id", quoteId)
      .order("version", { ascending: false }).limit(1).maybeSingle();
    if (last.error) return { error: last.error.message };
    if (last.data?.status === "approved") quoteId = undefined;
    else if (last.data?.status === "draft") return { error: "Já existe um rascunho aberto neste orçamento. Publique ou edite-o.", quoteId };
    else version = (last.data?.version ?? 0) + 1;
  }
  if (!quoteId) {
    const created = await db.from("quotes").insert({ workspace_id: ws, opportunity_id: o.opportunityId, billed_by: o.billedBy }).select("id").single();
    if (created.error) return { error: created.error.message };
    quoteId = created.data.id as string;
  }
  const row = await db.from("quote_versions").insert({
    workspace_id: ws, quote_id: quoteId, version, items: o.option.items, freight_cents: o.freightCents,
    discount_cents: o.discountCents, total_cents: o.option.totalCents, delivery_estimate: o.option.deliveryEstimate,
    valid_until: addDays(o.today, o.quoteDays), needs_margin_approval: o.option.reasons.length > 0 || o.option.pending.length > 0,
  }).select("id").single();
  if (row.error) return { error: row.error.message, quoteId };
  const versionId = row.data.id as string;
  const costs = await writeCosts(db, {
    quote_version_id: versionId, workspace_id: ws, ...o.option.costs, margin_bps: o.option.marginBps,
    min_margin_bps: o.option.minMarginBps, needed_by: o.neededBy, lead_days: o.option.leadDays,
    pending_costs: o.option.pending, fee_cents: o.option.feeCents, floor_bps: o.option.minMarginBps,
  });
  // Sem custos o rascunho não publica; o erro fica visível para o operador salvar de novo.
  if (costs.error) return { error: `Rascunho criado sem os custos: ${costs.error.message}`, quoteId };
  return { quoteId, versionId };
}

/** Grava os custos; sem as colunas da migração 0031, grava como antes (menos quando há taxa a registrar). */
export async function writeCosts(db: SupabaseClient, row: Record<string, unknown>, mode: "insert" | "upsert" = "insert") {
  const first = await db.from("quote_version_costs")[mode](row);
  if (!first.error || !["42703", "PGRST204"].includes(first.error.code ?? "")) return first;
  const rest = { ...row };
  const fee_cents = rest.fee_cents;
  for (const key of ["pending_costs", "fee_cents", "floor_bps"]) delete rest[key];
  if (Number(fee_cents) > 0) {
    return { ...first, error: { ...first.error, message: "Aplique a migração 0031 antes de usar tributos e taxas." } };
  }
  return db.from("quote_version_costs")[mode](rest);
}

/** Maior mínimo entre a operação, o gravado na geração e os produtos citados pelo nome nos itens. */
export async function marginFloor(db: SupabaseClient, workspaceId: string, items: Item[], workspaceBps?: number, storedBps?: number | null) {
  const wanted = new Set(items.map((i) => i.description.trim().toLowerCase()));
  const { data: rows, error } = await db.from("product_commercials").select("product_id,min_margin_bps").eq("workspace_id", workspaceId)
    .gt("min_margin_bps", floorBps(workspaceBps, storedBps)).limit(1000);
  // Falha de leitura não pode baixar o piso.
  if (error) throw new Error("Não foi possível conferir a margem mínima. Tente de novo.");
  if (!rows?.length || !wanted.size) return floorBps(workspaceBps, storedBps);
  const { data: products, error: productError } = await db.from("products").select("id,name").eq("workspace_id", workspaceId)
    .in("id", rows.map((r) => r.product_id));
  if (productError) throw new Error("Não foi possível conferir a margem mínima. Tente de novo.");
  const ids = new Set((products ?? []).filter((p) => wanted.has(String(p.name).trim().toLowerCase())).map((p) => p.id));
  return floorBps(workspaceBps, storedBps, ...rows.filter((r) => ids.has(r.product_id)).map((r) => r.min_margin_bps));
}
