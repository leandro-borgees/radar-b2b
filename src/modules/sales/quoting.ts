/** Grava a opção escolhida como rascunho do fluxo existente e relê o piso de margem das versões. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { floorBps, type Option } from "./briefing";
import { breaches, policiesFor } from "./margin-policy";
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
  let rule: ReturnType<typeof breaches>;
  try {
    rule = breaches(await policiesFor(db, ws, quoteId, o.option.items), { total: o.option.totalCents, marginBps: o.option.marginBps });
  } catch (e) {
    return { error: (e as Error).message, quoteId };
  }
  const row = await db.from("quote_versions").insert({
    workspace_id: ws, quote_id: quoteId, version, items: o.option.items, freight_cents: o.freightCents,
    discount_cents: o.discountCents, total_cents: o.option.totalCents, delivery_estimate: o.option.deliveryEstimate,
    valid_until: addDays(o.today, o.quoteDays), needs_margin_approval: o.option.reasons.length > 0 || o.option.pending.length > 0 || !!rule,
  }).select("id").single();
  if (row.error) return { error: row.error.message, quoteId };
  const versionId = row.data.id as string;
  const costs = await writeCosts(db, {
    quote_version_id: versionId, workspace_id: ws, ...o.option.costs, margin_bps: o.option.marginBps,
    min_margin_bps: o.option.minMarginBps, needed_by: o.neededBy, lead_days: o.option.leadDays,
    pending_costs: o.option.pending, fee_cents: o.option.feeCents, floor_bps: o.option.minMarginBps,
    ...(o.option.costSources.length ? { cost_sources: o.option.costSources } : {}), value_origins: o.option.origins,
  });
  // Sem custos o rascunho não publica; o erro fica visível para o operador salvar de novo.
  if (costs.error) return { error: `Rascunho criado sem os custos: ${costs.error.message}`, quoteId };
  return { quoteId, versionId };
}

type Supplied = { supply_cents: unknown; packaging_cents: unknown; other_direct_cents: unknown; fee_cents?: unknown };

/** Mesmos produtos, quantidades e custos vindos do catálogo (a taxa, somada em outros diretos, não conta). */
export function sameSupply(before: unknown, after: Item[], stored: Supplied, costs: Supplied, fee: number) {
  const lines = (l: unknown) => JSON.stringify((Array.isArray(l) ? (l as Item[]) : []).map((i) => [i.product_id ?? i.description, i.quantity]).sort());
  return lines(before) === lines(after) && Number(stored.supply_cents) === Number(costs.supply_cents)
    && Number(stored.packaging_cents) === Number(costs.packaging_cents)
    && Number(stored.other_direct_cents) - Number(stored.fee_cents ?? 0) === Number(costs.other_direct_cents) - fee;
}

/** Grava os custos; sem as colunas da migração 0031, grava como antes (menos quando há taxa a registrar). */
export async function writeCosts(db: SupabaseClient, row: Record<string, unknown>, mode: "insert" | "upsert" = "insert") {
  const unknownColumn = (code?: string) => ["42703", "PGRST204"].includes(code ?? "");
  let first = await db.from("quote_version_costs")[mode](row);
  // Sem a 0064 só a origem por valor deixa de ser gravada.
  if (unknownColumn(first.error?.code) && "value_origins" in row) {
    const { value_origins: _origins, ...older } = row;
    void _origins;
    row = older;
    first = await db.from("quote_version_costs")[mode](row);
  }
  // Sem a 0059 sai só a origem do custo: pendência, taxa e piso continuam gravados.
  if (unknownColumn(first.error?.code) && "cost_sources" in row) {
    const { cost_sources: _sources, ...older } = row;
    void _sources;
    row = older;
    first = await db.from("quote_version_costs")[mode](row);
  }
  if (!first.error || !unknownColumn(first.error.code)) return first;
  const rest = { ...row };
  const fee_cents = rest.fee_cents;
  for (const key of ["pending_costs", "fee_cents", "floor_bps"]) delete rest[key];
  if (Number(fee_cents) > 0) {
    return { ...first, error: { ...first.error, message: "Aplique a migração 0031 antes de usar tributos e taxas." } };
  }
  return db.from("quote_version_costs")[mode](rest);
}

/**
 * Maior mínimo entre a operação, o gravado na geração e os produtos dos itens. Mesma regra do banco (0041):
 * id do item; nome (itens antigos); e os produtos já citados, salvo se todo item tem vínculo e o nome do produto.
 */
export async function marginFloor(db: SupabaseClient, workspaceId: string, items: Item[], workspaceBps?: number, storedBps?: number | null,
  quoteId?: string) {
  const base = floorBps(workspaceBps, storedBps);
  const failed = () => new Error("Não foi possível conferir a margem mínima. Tente de novo.");
  const { data: rows, error } = await db.from("product_commercials").select("product_id,min_margin_bps").eq("workspace_id", workspaceId)
    .gt("min_margin_bps", base).limit(1000);
  // Falha de leitura não pode baixar o piso.
  if (error) throw failed();
  if (!rows?.length || !items.length) return base;
  const linked = items.flatMap((i) => (i.product_id ? [i.product_id] : []));
  const { data: products, error: productError } = await db.from("products").select("id,name").eq("workspace_id", workspaceId)
    .in("id", [...rows.map((r) => r.product_id), ...linked]);
  if (productError) throw failed();
  const norm = (s: unknown) => String(s).trim().toLowerCase();
  const names = new Set(items.map((i) => norm(i.description)));
  const known = new Map((products ?? []).map((p) => [p.id as string, norm(p.name)]));
  const ids = new Set([...linked, ...(products ?? []).filter((p) => names.has(norm(p.name))).map((p) => p.id as string)]);
  // Só o item com vínculo e texto igual ao nome do produto dispensa a memória do orçamento.
  if (quoteId && items.some((i) => !i.product_id || known.get(i.product_id) !== norm(i.description))) {
    const memory = await db.from("quote_product_links").select("product_id").eq("workspace_id", workspaceId).eq("quote_id", quoteId);
    // Sem a migração 0041 a tabela não existe: vale o que os itens dizem.
    if (memory.error && !["42P01", "PGRST205"].includes(memory.error.code ?? "")) throw failed();
    for (const link of memory.data ?? []) ids.add(link.product_id as string);
  }
  return floorBps(base, ...rows.filter((r) => ids.has(r.product_id)).map((r) => r.min_margin_bps));
}
