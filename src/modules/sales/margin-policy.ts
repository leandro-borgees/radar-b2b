/**
 * Regras de margem por segmento, quantidade e campanha (0056). Só elevam a exigência; o piso geral e o do
 * produto continuam em `marginFloor`. O banco repete a conta (private.policy_blocks) e é quem barra a publicação.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { missingTable } from "@/modules/reports/sales";

export type Approver = "owner" | "commercial_manager";
export const APPROVER_LABEL: Record<Approver, string> = { owner: "proprietário", commercial_manager: "gestor comercial" };
export type MarginPolicy = {
  id: string; name: string; min_margin_bps: number; segment: string | null; campaign: string | null;
  min_quantity: number | null; max_quantity: number | null; approver: Approver; active: boolean;
};
export type Deal = { segment: string | null; campaign: string | null };

const norm = (s: unknown) => String(s ?? "").trim().toLowerCase();

export function matchPolicies(policies: MarginPolicy[], deal: Deal, items: { quantity: number }[]) {
  const qty = Math.max(0, ...items.map((i) => Number(i.quantity)));
  return policies.filter((p) => p.active
    && (p.segment === null || norm(p.segment) === norm(deal.segment))
    && (p.campaign === null || norm(p.campaign) === norm(deal.campaign))
    && (p.min_quantity === null || qty >= p.min_quantity)
    && (p.max_quantity === null || qty <= p.max_quantity));
}

/** Regras que se aplicam a este orçamento. Sem a migração: nenhuma. Falha de leitura lança (não baixa o piso). */
export async function policiesFor(db: SupabaseClient, ws: string, quoteId: string, items: { quantity: number }[]) {
  const failed = () => new Error("Não foi possível conferir as regras de margem. Tente de novo.");
  const { data, error } = await db.from("margin_policies")
    .select("id,name,min_margin_bps,segment,campaign,min_quantity,max_quantity,approver,active").eq("workspace_id", ws).eq("active", true).limit(500);
  if (error) {
    if (missingTable(error)) return [];
    throw failed();
  }
  if (!data?.length) return [];
  const quote = await db.from("quotes").select("opportunity_id").eq("workspace_id", ws).eq("id", quoteId).maybeSingle();
  if (quote.error || !quote.data) throw failed();
  const opp = await db.from("opportunities").select("company_id,attributed_origin").eq("workspace_id", ws).eq("id", quote.data.opportunity_id).maybeSingle();
  if (opp.error || !opp.data) throw failed();
  const company = opp.data.company_id
    ? await db.from("companies").select("segment").eq("workspace_id", ws).eq("id", opp.data.company_id).maybeSingle() : null;
  if (company?.error) throw failed();
  const origin = (opp.data.attributed_origin ?? {}) as { utm_campaign?: string; campaign_id?: string };
  return matchPolicies(data as MarginPolicy[],
    { segment: (company?.data?.segment as string) ?? null, campaign: origin.utm_campaign || origin.campaign_id || null }, items);
}

/** Entre as regras aplicáveis, as descumpridas pela margem informada, com a alçada mais estrita. */
export function breaches(matched: MarginPolicy[], priced: { total: number; marginBps: number }) {
  const hit = matched.filter((p) => priced.marginBps < p.min_margin_bps || priced.total === 0);
  if (!hit.length) return null;
  const approver: Approver = hit.some((p) => p.approver === "owner") ? "owner" : "commercial_manager";
  const bps = Math.max(...hit.map((p) => p.min_margin_bps));
  return {
    approver, bps,
    reason: `margem abaixo da regra ${hit.map((p) => `"${p.name}"`).join(", ")} (mínimo ${(bps / 100).toLocaleString("pt-BR")}%, aprovação: ${APPROVER_LABEL[approver]})`,
  };
}

/** Maior exigência entre o piso já calculado e as regras aplicáveis (para sugerir desconto máximo). */
export const policyFloor = (floor: number, matched: MarginPolicy[]) => Math.max(floor, ...matched.map((p) => p.min_margin_bps));

/** Formulário -> linha. Percentual com vírgula; campo vazio = qualquer. */
export function parsePolicy(get: (name: string) => string) {
  const text = (n: string) => get(n).trim() || null;
  const int = (n: string) => (text(n) === null ? null : Number(text(n)));
  const bps = Math.round(Number(get("margin").trim().replace(",", ".")) * 100);
  const row = {
    name: get("name").trim(), min_margin_bps: bps, segment: text("segment"), campaign: text("campaign"),
    min_quantity: int("min_quantity"), max_quantity: int("max_quantity"),
    approver: (get("approver") === "commercial_manager" ? "commercial_manager" : "owner") as Approver,
  };
  if (row.name.length < 2) return { error: "Informe o nome da regra." };
  if (!(bps >= 1 && bps <= 10000)) return { error: "Informe a margem mínima entre 0,01% e 100%." };
  const quantities = [row.min_quantity, row.max_quantity].filter((q) => q !== null);
  if (quantities.some((q) => !Number.isInteger(q) || q! <= 0)) return { error: "Quantidade inválida." };
  if (row.min_quantity && row.max_quantity && row.max_quantity < row.min_quantity) return { error: "A quantidade máxima é menor que a mínima." };
  if (!row.segment && !row.campaign && !quantities.length) return { error: "Informe segmento, campanha ou quantidade." };
  return row;
}
