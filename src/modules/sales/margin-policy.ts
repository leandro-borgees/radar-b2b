/**
 * Regras de margem por segmento, quantidade e campanha (0056), produto e vigência (0063). Só elevam a exigência; o
 * piso geral e o do produto continuam em `marginFloor`. Precedência: todas as vigentes que se aplicam valem juntas,
 * com a maior margem e a alçada mais estrita. O banco repete a conta (private.policy_blocks) e barra a publicação.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { today } from "@/lib/format";
import { missingTable } from "@/modules/reports/sales";

export type Approver = "owner" | "commercial_manager";
export const APPROVER_LABEL: Record<Approver, string> = { owner: "proprietário", commercial_manager: "gestor comercial" };
export type MarginPolicy = {
  id: string; name: string; min_margin_bps: number; segment: string | null; campaign: string | null;
  min_quantity: number | null; max_quantity: number | null; approver: Approver; active: boolean;
  /** Migração 0063. */
  product_id?: string | null; valid_from?: string | null; valid_until?: string | null;
};
export type Deal = {
  segment: string | null; campaign: string | null;
  /** Data de hoje (AAAA-MM-DD) no fuso da operação. */
  today?: string;
  /** Regras por produto: nome de cada produto citado e os que o orçamento já teve (0041). */
  names?: Map<string, string>; remembered?: Set<string>;
};
type DealItem = { quantity: number; product_id?: string | null; description?: string };

const norm = (s: unknown) => String(s ?? "").trim().toLowerCase();

const day = (d: unknown) => (d instanceof Date ? d.toISOString() : String(d)).slice(0, 10);

/** Itens a que uma regra de produto se refere: pelo vínculo ou nome; sem nenhum, os sem vínculo fiel se já foi citado. */
function itemsOf(product: string, items: DealItem[], deal: Deal) {
  const name = deal.names?.get(product);
  const direct = items.filter((i) => i.product_id === product || (!!name && norm(i.description) === name));
  if (direct.length || !deal.remembered?.has(product)) return direct;
  return items.filter((i) => !i.product_id || deal.names?.get(i.product_id) !== norm(i.description));
}

export function matchPolicies(policies: MarginPolicy[], deal: Deal, items: DealItem[]) {
  const qty = Math.max(0, ...items.map((i) => Number(i.quantity)));
  return policies.filter((p) => {
    const mine = p.product_id ? itemsOf(p.product_id, items, deal) : null;
    if (mine && !mine.length) return false;
    const n = mine ? mine.reduce((t, i) => t + Number(i.quantity), 0) : qty;
    return p.active
      && (!p.valid_from || !deal.today || day(p.valid_from) <= deal.today)
      && (!p.valid_until || !deal.today || day(p.valid_until) >= deal.today)
      && (p.segment === null || norm(p.segment) === norm(deal.segment))
      && (p.campaign === null || norm(p.campaign) === norm(deal.campaign))
      && (p.min_quantity === null || n >= p.min_quantity)
      && (p.max_quantity === null || n <= p.max_quantity);
  });
}

const COLUMNS = "id,name,min_margin_bps,segment,campaign,min_quantity,max_quantity,approver,active";

/** Regras ligadas. Sem a migração: nenhuma. Falha de leitura lança (não baixa o piso). */
export async function activePolicies(db: SupabaseClient, ws: string): Promise<MarginPolicy[]> {
  const read = (columns: string) => db.from("margin_policies").select(columns).eq("workspace_id", ws).eq("active", true).limit(500);
  let found = await read(`${COLUMNS},product_id,valid_from,valid_until`);
  // Sem a 0063 não há regra por produto nem vigência: valem as da 0056.
  if (found.error && ["42703", "PGRST204"].includes(found.error.code ?? "")) found = await read(COLUMNS);
  if (found.error) {
    if (missingTable(found.error)) return [];
    throw new Error("Não foi possível conferir as regras de margem. Tente de novo.");
  }
  return (found.data ?? []) as unknown as MarginPolicy[];
}

/** Regras que se aplicam a este orçamento. Sem a migração: nenhuma. Falha de leitura lança (não baixa o piso). */
export async function policiesFor(db: SupabaseClient, ws: string, quoteId: string, items: DealItem[], now = new Date()) {
  const failed = () => new Error("Não foi possível conferir as regras de margem. Tente de novo.");
  const policies = await activePolicies(db, ws);
  if (!policies.length) return [];
  const quote = await db.from("quotes").select("opportunity_id").eq("workspace_id", ws).eq("id", quoteId).maybeSingle();
  if (quote.error || !quote.data) throw failed();
  const opp = await db.from("opportunities").select("company_id,attributed_origin").eq("workspace_id", ws).eq("id", quote.data.opportunity_id).maybeSingle();
  if (opp.error || !opp.data) throw failed();
  const company = opp.data.company_id
    ? await db.from("companies").select("segment").eq("workspace_id", ws).eq("id", opp.data.company_id).maybeSingle() : null;
  if (company?.error) throw failed();
  const origin = (opp.data.attributed_origin ?? {}) as { utm_campaign?: string; campaign_id?: string };
  const deal: Deal = { segment: (company?.data?.segment as string) ?? null, campaign: origin.utm_campaign || origin.campaign_id || null };
  if (policies.some((p) => p.valid_from || p.valid_until)) {
    const space = await db.from("workspaces").select("timezone").eq("id", ws).single();
    if (space.error) throw failed();
    deal.today = today(space.data.timezone as string, now);
  }
  const ruled = policies.flatMap((p) => (p.product_id ? [p.product_id] : []));
  if (ruled.length) {
    const ids = [...new Set([...ruled, ...items.flatMap((i) => (i.product_id ? [i.product_id] : []))])];
    const products = await db.from("products").select("id,name").eq("workspace_id", ws).in("id", ids);
    const links = await db.from("quote_product_links").select("product_id").eq("workspace_id", ws).eq("quote_id", quoteId);
    if (products.error || (links.error && !missingTable(links.error))) throw failed();
    deal.names = new Map((products.data ?? []).map((p) => [p.id as string, norm(p.name)]));
    deal.remembered = new Set((links.data ?? []).map((l) => l.product_id as string));
  }
  return matchPolicies(policies, deal, items);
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
  // Só vão na linha quando preenchidos: sem a migração 0063 o restante continua salvando.
  const product_id = text("product_id"), valid_from = text("valid_from"), valid_until = text("valid_until");
  if ([valid_from, valid_until].some((d) => d && !/^\d{4}-\d{2}-\d{2}$/.test(d))) return { error: "Data de vigência inválida." };
  if (valid_from && valid_until && valid_until < valid_from) return { error: "A vigência termina antes de começar." };
  if (!row.segment && !row.campaign && !product_id && !quantities.length) return { error: "Informe produto, segmento, campanha ou quantidade." };
  return { ...row, ...(product_id ? { product_id } : {}), ...(valid_from ? { valid_from } : {}), ...(valid_until ? { valid_until } : {}) };
}
