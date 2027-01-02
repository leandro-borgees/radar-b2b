/** Quantidade, orçamento e produto confirmados por uma pessoa na oportunidade (migração 0043). */
import type { SupabaseClient } from "@supabase/supabase-js";

export const missingColumn = (e: { code?: string } | null | undefined) => !!e && ["42703", "PGRST204"].includes(e.code ?? "");
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export type ConfirmedDeal = { quantity: number | null; budgetCents: number | null; productId: string | null; neededBy: string | null };

/** `null` = oportunidade inexistente ou migração 0043 ainda não aplicada. */
export async function loadConfirmed(db: SupabaseClient, ws: string, opportunityId: string): Promise<ConfirmedDeal | null> {
  if (!UUID.test(opportunityId)) return null;
  const r = await db.from("opportunities").select("confirmed_quantity,confirmed_budget_cents,confirmed_product_id,desired_delivery")
    .eq("workspace_id", ws).eq("id", opportunityId).maybeSingle();
  if (r.error) {
    if (missingColumn(r.error)) return null;
    throw new Error(r.error.message);
  }
  const o = r.data as Record<string, unknown> | null;
  if (!o) return null;
  const day = o.desired_delivery;
  return {
    quantity: (o.confirmed_quantity as number | null) ?? null,
    budgetCents: o.confirmed_budget_cents == null ? null : Number(o.confirmed_budget_cents),
    productId: (o.confirmed_product_id as string | null) ?? null,
    neededBy: day instanceof Date ? day.toISOString().slice(0, 10) : (day as string | null) ?? null,
  };
}

/** Campos das telas de cotação e do configurador. O orçamento só entra no configurador, como limite de comparação. */
export function confirmedParams(c: ConfirmedDeal, screen: "quote" | "kit"): Record<string, string> {
  return Object.fromEntries(Object.entries({
    quantity: c.quantity, needed_by: c.neededBy,
    ...(screen === "quote" ? { product: c.productId } : {
      item_0: c.productId, budget_total: c.budgetCents === null ? null : (c.budgetCents / 100).toFixed(2).replace(".", ","),
    }),
  }).flatMap(([k, v]) => (v ? [[k, String(v)]] : [])));
}

export const quotePath = (opportunityId: string, c: ConfirmedDeal) =>
  `/cotacoes/gerar?${new URLSearchParams({ opportunity: opportunityId, ...confirmedParams(c, "quote") })}`;
