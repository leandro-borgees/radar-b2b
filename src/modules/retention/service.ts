/** Lê pedidos e perdas, grava sugestões em retention_actions e marca as bloqueadas por descadastro. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { contactBlock, type Suppression } from "@/modules/cadence/eligibility";
import { localDay } from "@/modules/reports/metrics";
import { chunks, fetchAll } from "@/modules/reports/fetch";
import { matchImported, postSale, recovery, reminders, repurchases,
  type Delivery, type Lost, type Purchase, type Sale, type Suggestion } from "./rules";

type Row = Record<string, unknown>;
const all = (db: SupabaseClient, ws: string, table: string, cols: string, order = "id") =>
  fetchAll<Row>((a, b) => db.from(table).select(cols).eq("workspace_id", ws).order(order).range(a, b));
/** Só as linhas ligadas aos ids pedidos, em lotes. */
async function among(db: SupabaseClient, ws: string, table: string, cols: string, column: string, ids: unknown[], order = "id") {
  const out: Row[] = [];
  for (const part of chunks([...new Set(ids.map(String))])) {
    out.push(...await fetchAll<Row>((a, b) => db.from(table).select(cols).eq("workspace_id", ws).in(column, part).order(order).range(a, b)));
  }
  return out;
}
const byId = (rows: Row[], key = "id") => new Map(rows.map((r) => [r[key] as string, r]));
const s = (v: unknown) => (v == null ? null : String(v));
const n = (v: unknown) => (v == null ? null : Number(v));

/** Compras importadas (past_orders) e pedidos entregues pelo Radar. */
export async function loadPurchases(db: SupabaseClient, ws: string, tz: string) {
  const past = await all(db, ws, "past_orders", "company_id,ordered_on,item,quantity,event_name,art_reference,amount_cents");
  const purchases: Purchase[] = past.map((p) => ({
    companyId: String(p.company_id), on: String(p.ordered_on).slice(0, 10), item: String(p.item), quantity: n(p.quantity),
    eventName: s(p.event_name), artReference: s(p.art_reference), amountCents: n(p.amount_cents), marginCents: null,
  }));

  // Só o que foi entregue interessa: o resto do histórico de produção e orçamentos não vem do banco.
  const orders = await fetchAll<Row>((a, b) => db.from("production_orders").select("id,quote_version_id,quantity,status,created_at")
    .eq("workspace_id", ws).eq("status", "delivered").order("id").range(a, b));
  const events = await among(db, ws, "production_events", "order_id,status,occurred_at", "order_id", orders.map((o) => o.id));
  const versionIds = orders.map((o) => o.quote_version_id);
  const versions = byId(await among(db, ws, "quote_versions", "id,quote_id,total_cents,items", "id", versionIds));
  const quotes = byId(await among(db, ws, "quotes", "id,opportunity_id", "id", [...versions.values()].map((v) => v.quote_id)));
  const opps = byId(await among(db, ws, "opportunities", "id,company_id,title", "id", [...quotes.values()].map((q) => q.opportunity_id)));
  // Sem permissão para custos, o RLS devolve vazio e a margem fica desconhecida.
  const costs = byId(await among(db, ws, "quote_version_costs",
    "quote_version_id,supply_cents,engraving_cents,other_direct_cents,packaging_cents,freight_cost_cents",
    "quote_version_id", versionIds, "quote_version_id"), "quote_version_id");

  const deliveries: Delivery[] = [];
  // Vendas entregues, uma por versão, para não contar de novo o que também veio na planilha.
  const sales = new Map<string, Sale & { at: number }>();
  const counted = new Set<string>();
  for (const o of orders) {
    if (o.status !== "delivered") continue;
    const mine = events.filter((e) => e.order_id === o.id);
    const at = mine.filter((e) => e.status === "delivered").map((e) => String(e.occurred_at)).sort().pop();
    if (!at) continue;
    const version = versions.get(String(o.quote_version_id));
    const opp = version && opps.get(String(quotes.get(String(version.quote_id))?.opportunity_id));
    const item = (version?.items as { description?: string }[] | undefined)?.[0]?.description ?? String(opp?.title ?? "item não informado");
    const on = localDay(at, tz);
    deliveries.push({ orderId: String(o.id), companyId: s(opp?.company_id), opportunityId: s(opp?.id), deliveredOn: on, item,
      reworked: mine.some((e) => e.status === "rework"), satisfaction: null });
    if (!opp?.company_id) continue;
    // Uma versão aprovada conta o valor uma única vez, mesmo dividida em vários pedidos.
    const first = !counted.has(String(o.quote_version_id));
    counted.add(String(o.quote_version_id));
    const cost = costs.get(String(o.quote_version_id));
    const total = first ? n(version?.total_cents) : 0;
    const costCents = cost ? ["supply_cents", "engraving_cents", "other_direct_cents", "packaging_cents", "freight_cost_cents"]
      .reduce((t, k) => t + Number(cost[k] ?? 0), 0) : 0;
    const key = String(o.quote_version_id);
    const ordered = localDay(String(o.created_at), tz);
    const sale = sales.get(key);
    if (sale) {
      sale.quantity = sale.quantity === null || o.quantity == null ? null : sale.quantity + Number(o.quantity);
      if (ordered < sale.orderedOn) sale.orderedOn = ordered;
      if (on > sale.deliveredOn) sale.deliveredOn = on;
    } else {
      const described = ((version?.items ?? []) as { description?: string }[]).map((i) => String(i.description ?? "")).filter(Boolean);
      sales.set(key, { companyId: String(opp.company_id), items: described.length ? described : [item],
        quantity: n(o.quantity), amountCents: n(version?.total_cents), orderedOn: ordered, deliveredOn: on, at: purchases.length });
    }
    purchases.push({ companyId: String(opp.company_id), on, item, quantity: n(o.quantity), eventName: null, artReference: null,
      amountCents: total, marginCents: total === null || !costCents ? null : first ? total - costCents : 0 });
  }
  const list = [...sales.values()];
  const imported = purchases.slice(0, past.length);
  const { same, doubts } = matchImported(imported, list);
  // A entrega do Radar prevalece; evento e arte só a planilha conhece.
  for (const m of same) {
    const radar = purchases[list[m.sale].at];
    radar.eventName = imported[m.past].eventName;
    radar.artReference = imported[m.past].artReference;
  }
  const dropped = new Set(same.map((m) => m.past));
  return {
    purchases: purchases.filter((_, i) => !dropped.has(i)), deliveries, merged: dropped.size,
    doubts: doubts.map((d) => ({ imported: imported[d.past], delivered: list[d.sale] })),
  };
}

export async function loadLost(db: SupabaseClient, ws: string, tz: string): Promise<Lost[]> {
  const opps = (await fetchAll<Row>((a, b) => db.from("opportunities")
    .select("id,company_id,title,loss_reason,desired_delivery,created_at").eq("workspace_id", ws)
    .not("loss_reason", "is", null).order("id").range(a, b))).filter((o) => o.loss_reason);
  if (!opps.length) return [];
  const stages: Row[] = [];
  for (const ids of chunks(opps.map((o) => String(o.id)))) {
    stages.push(...await fetchAll<Row>((a, b) => db.from("activities").select("opportunity_id,occurred_at")
      .eq("workspace_id", ws).eq("kind", "stage").in("opportunity_id", ids).order("occurred_at").range(a, b)));
  }
  const lostAt = new Map(stages.map((a) => [a.opportunity_id as string, String(a.occurred_at)]));
  const signals = (await all(db, ws, "signals", "id,company_id,description,status,created_at", "created_at"))
    .filter((x) => x.company_id && x.status !== "dismissed" && x.status !== "expired");
  return opps.map((o) => {
    const at = lostAt.get(String(o.id)) ?? String(o.created_at);
    const signal = signals.filter((x) => x.company_id === o.company_id && Date.parse(String(x.created_at)) > Date.parse(at)).pop();
    return {
      opportunityId: String(o.id), companyId: s(o.company_id), title: String(o.title), reason: String(o.loss_reason),
      lostOn: localDay(at, tz), desiredDelivery: o.desired_delivery ? String(o.desired_delivery).slice(0, 10) : null,
      newSignal: signal ? { id: String(signal.id), description: String(signal.description) } : null,
    };
  });
}

/** Motivo do bloqueio por empresa/oportunidade, a partir do descadastro e da lista de supressão. */
export async function blockChecker(db: SupabaseClient, ws: string) {
  const contacts = await all(db, ws, "contacts", "id,company_id,email,phone,whatsapp_permission");
  const suppressions = (await all(db, ws, "suppressions", "channel,value")) as unknown as Suppression[];
  const opps = byId(await all(db, ws, "opportunities", "id,contact_id"));
  const block = (c: Row) => contactBlock(c as never, suppressions);
  return (companyId: string | null, opportunityId: string | null): string | null => {
    const contactId = opportunityId ? opps.get(opportunityId)?.contact_id : null;
    const direct = contactId ? contacts.find((c) => c.id === contactId) : null;
    if (direct) return block(direct);
    const list = companyId ? contacts.filter((c) => c.company_id === companyId) : [];
    // Sem contato definido: bloqueia só quando nenhum contato da empresa pode ser abordado.
    return list.length && list.every((c) => block(c)) ? block(list[0]) : null;
  };
}

/** Idempotente. `db` precisa poder escrever em retention_actions; tudo é filtrado pela operação. */
export async function syncRetention(db: SupabaseClient, ws: string,
  o: { today: string; timezone: string; commercialRules?: Record<string, unknown> | null }) {
  const { purchases, deliveries } = await loadPurchases(db, ws, o.timezone);
  const existing = await all(db, ws, "retention_actions", "id,dedupe_key,company_id,opportunity_id,status,outcome");
  const outcomes = new Map(existing.map((r) => [String(r.dedupe_key), s(r.outcome)]));
  for (const d of deliveries) d.satisfaction = outcomes.get(`satisfaction:${d.orderId}`) ?? null;
  const suggestions: Suggestion[] = [
    ...postSale(deliveries, reminders(o.commercialRules), o.today),
    ...repurchases(purchases, o.today),
    ...(await loadLost(db, ws, o.timezone)).flatMap((l) => recovery(l) ?? []),
  ];
  const blocked = await blockChecker(db, ws);
  // Empresa com contato sazonal aberto não ganha recompra em paralelo; a sugestão volta quando ele for resolvido.
  const seasonal = new Set(existing.filter((r) => r.status === "open" && String(r.dedupe_key).startsWith("season:")).map((r) => s(r.company_id)));
  const fresh = suggestions.filter((x) => !outcomes.has(x.dedupeKey) && !(x.kind === "repurchase" && seasonal.has(x.companyId)));
  if (fresh.length) {
    const { error } = await db.from("retention_actions").upsert(fresh.map((x) => ({
      workspace_id: ws, company_id: x.companyId, opportunity_id: x.opportunityId, kind: x.kind, due_on: x.dueOn,
      title: x.title.slice(0, 200), message: x.message, basis: x.basis, dedupe_key: x.dedupeKey,
      status: blocked(x.companyId, x.opportunityId) ? "blocked" : "open",
    })), { onConflict: "workspace_id,dedupe_key", ignoreDuplicates: true });
    if (error) throw new Error(error.message);
  }
  // Reavalia as antigas: um descadastro posterior bloqueia; avaliação após insatisfação é descartada.
  const unhappy = new Set(deliveries.filter((d) => d.satisfaction === "Insatisfeito").map((d) => `review:${d.orderId}`));
  for (const r of existing) {
    if (r.status !== "open" && r.status !== "blocked") continue;
    const status = unhappy.has(String(r.dedupe_key)) ? "dismissed"
      : blocked(s(r.company_id), s(r.opportunity_id)) ? "blocked" : "open";
    if (status === r.status) continue;
    const { error } = await db.from("retention_actions").update({ status }).eq("workspace_id", ws).eq("id", r.id);
    if (error) throw new Error(error.message);
  }
  return { created: fresh.length, purchases: purchases.length };
}
