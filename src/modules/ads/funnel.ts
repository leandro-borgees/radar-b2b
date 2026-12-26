/**
 * Funil por campanha até o pedido válido (R3-03). Custos, receita e margem vêm do relatório de marketing
 * (mesma regra de pedido do painel); aqui só entram entrega, orçados e o diagnóstico. null = desconhecido.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Role } from "@/lib/roles";
import { loadAttribution } from "@/modules/marketing/report-data";
import type { Indicators, Model } from "@/modules/marketing/report";
import { chunks, fetchAll } from "@/modules/reports/fetch";
import { rate, type Period } from "@/modules/reports/metrics";

export const FUNNEL = {
  impressions: 1000, ctr: 0.005, clicks: 100, leadRate: 0.01, leads: 10, qualifiedRate: 0.3,
  qualified: 5, quoteDays: 3, staleRate: 0.5, quoted: 5, closeRate: 0.1, maturityDays: 14, orders: 3,
};
const DAY = 86_400_000;

export type Delivery = { impressions: number; clicks: number; costCents: number | null };
export type FunnelLead = { created_at: string; qualified_at: string | null; won_at: string | null; quoted_at: string | null; form: boolean; outside_window?: boolean };
export type Diagnosis = {
  kind: "tracking" | "sample" | "ctr" | "landing_page" | "qualification" | "delay" | "closing" | "margin";
  title: string; sample: number; risk: "low" | "medium" | "high"; confidence: "insufficient" | "low" | "medium";
  evidence: Record<string, unknown>;
};

const pct = (v: number) => `${(v * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`;

/** Cada etapa só é julgada com o próprio denominador; sem mínimo em nenhuma, a resposta é "amostra pequena". */
export function diagnose(input: {
  delivery: Delivery; leads: FunnelLead[] | null; marginCents: number | null; now?: Date;
}): Diagnosis[] {
  const { delivery: d, leads } = input;
  const now = (input.now ?? new Date()).getTime();
  const out: Diagnosis[] = [];
  let assessed = 0;
  const add = (kind: Diagnosis["kind"], title: string, sample: number, minimum: number, risk: Diagnosis["risk"],
    data: Record<string, unknown>, hipotese: string, expectativa: string) => out.push({
    kind, title, sample, risk, confidence: sample >= 3 * minimum ? "medium" : "low",
    evidence: { ...data, limite: `mínimo de ${minimum} na etapa`, hipotese, expectativa, risco: "correlação não prova causa; teste uma mudança por vez" },
  });
  const check = (sample: number, minimum: number) => (sample >= minimum ? (assessed++, true) : false);

  if (check(d.impressions, FUNNEL.impressions) && d.clicks / d.impressions < FUNNEL.ctr) {
    add("ctr", `Poucos cliques para o alcance (${pct(d.clicks / d.impressions)}): revisar anúncio, palavras-chave e público`,
      d.impressions, FUNNEL.impressions, "low", { impressoes: d.impressions, cliques: d.clicks, referencia: pct(FUNNEL.ctr) },
      "o anúncio não conversa com quem o vê", "mais cliques por impressão, sem garantia de mais pedidos");
  }
  if (!leads) return out;
  // Formulário dentro da plataforma não passa pela página de destino.
  const native = leads.length > 0 && leads.filter((l) => l.form).length > leads.length / 2;
  if (!native && check(d.clicks, FUNNEL.clicks) && leads.length > 0 && leads.length / d.clicks < FUNNEL.leadRate) {
    add("landing_page", `Página converte pouco: ${leads.length} lead(s) em ${d.clicks} cliques`, d.clicks, FUNNEL.clicks, "medium",
      { cliques: d.clicks, leads: leads.length, referencia: pct(FUNNEL.leadRate) },
      "a página não sustenta a promessa do anúncio", "mais leads por clique; comparar com teste A/B");
  }
  if (d.clicks >= FUNNEL.clicks && !leads.length) {
    add("tracking", `Nenhum lead identificado em ${d.clicks} cliques: confira rastreamento e formulário antes de concluir desperdício`,
      d.clicks, FUNNEL.clicks, "medium", { cliques: d.clicks, leads: 0 }, "a captura ou o rastreamento falhou, ou a página não converte",
      "saber qual dos dois antes de mexer na verba");
  }
  const age = (l: FunnelLead) => (now - Date.parse(l.created_at)) / DAY;
  const judged = leads.filter((l) => age(l) >= FUNNEL.quoteDays);
  const qualified = judged.filter((l) => l.qualified_at);
  if (check(judged.length, FUNNEL.leads) && qualified.length / judged.length < FUNNEL.qualifiedRate) {
    add("qualification", `Poucos leads qualificados (${qualified.length} de ${judged.length})`, judged.length, FUNNEL.leads, "medium",
      { leads: judged.length, qualificados: qualified.length, referencia: pct(FUNNEL.qualifiedRate) },
      "o público ou a oferta atraem quem não compra, ou a qualificação está pendente", "menos leads e mais aderentes");
  }
  const stale = qualified.filter((l) => !l.quoted_at || Date.parse(l.quoted_at) - Date.parse(l.created_at) > FUNNEL.quoteDays * DAY);
  if (check(qualified.length, FUNNEL.qualified) && stale.length / qualified.length > FUNNEL.staleRate) {
    add("delay", `Demora comercial: ${stale.length} de ${qualified.length} qualificados sem orçamento em até ${FUNNEL.quoteDays} dias`,
      qualified.length, FUNNEL.qualified, "medium", { qualificados: qualified.length, atrasados: stale.length },
      "o interesse esfria antes do orçamento", "responder antes; não muda a mídia");
  }
  // Orçamento recente ainda está em maturação: não conta como perdido.
  const quoted = leads.filter((l) => l.quoted_at && !l.outside_window);
  const mature = quoted.filter((l) => l.won_at || now - Date.parse(l.quoted_at!) >= FUNNEL.maturityDays * DAY);
  const won = mature.filter((l) => l.won_at).length;
  if (check(mature.length, FUNNEL.quoted) && won / mature.length < FUNNEL.closeRate) {
    add("closing", `Poucos orçamentos viram pedido (${won} de ${mature.length} maduros)`, mature.length, FUNNEL.quoted, "medium",
      { orcados: mature.length, pedidos: won, em_maturacao: quoted.length - mature.length },
      "preço, prazo ou acompanhamento não fecham", "revisar motivos de perda antes de mexer na verba");
  }
  const orders = leads.filter((l) => l.won_at).length;
  if (input.marginCents !== null && d.costCents !== null && orders >= FUNNEL.orders && input.marginCents < d.costCents) {
    add("margin", "A margem dos pedidos não cobre o gasto de mídia", orders, FUNNEL.orders, "high",
      { pedidos: orders, margem_centavos: input.marginCents, gasto_centavos: d.costCents },
      "ticket ou margem baixos para o custo de aquisição", "avaliar ticket mínimo, oferta ou teto de verba");
  }
  if (!assessed) {
    out.push({
      kind: "sample", title: "Amostra pequena: ainda não dá para apontar o gargalo", sample: d.clicks, risk: "low", confidence: "insufficient",
      evidence: { impressoes: d.impressions, cliques: d.clicks, leads: leads.length },
    });
  }
  return out;
}

export type CampaignFunnel = {
  campaign: string; impressions: number | null; clicks: number | null; ctr: number | null; cpcCents: number | null;
  currency: string | null; quoted: number | null; indicators: Indicators; diagnoses: Diagnosis[];
};

export async function loadFunnel(db: SupabaseClient, ws: string, role: Role, p: Period, tz: string, model: Model = "first", now = new Date(), windowDays: number | null = null) {
  const report = await loadAttribution(db, ws, role, p, tz, model, windowDays);
  const metrics = report.can.media ? await fetchAll<{ campaign_external_id: string; currency: string; cost_cents: number; impressions: number; clicks: number }>(
    (a, b) => db.from("ad_metrics").select("campaign_external_id,currency,cost_cents,impressions,clicks").eq("workspace_id", ws)
      .neq("source", "demo").gte("day", p.from).lte("day", p.to).order("id").range(a, b)) : [];
  const quotedAt = new Map<string, string>();
  if (report.can.pipeline) {
    for (const ids of chunks(report.leads.map((l) => l.id))) {
      for (const q of await fetchAll<{ opportunity_id: string; created_at: string }>((a, b) => db.from("quotes")
        .select("opportunity_id,created_at").eq("workspace_id", ws).in("opportunity_id", ids).order("id").range(a, b))) {
        const known = quotedAt.get(q.opportunity_id);
        if (!known || q.created_at < known) quotedAt.set(q.opportunity_id, q.created_at);
      }
    }
  }
  const rows: CampaignFunnel[] = report.campaigns.map((c) => {
    const own = metrics.filter((m) => m.campaign_external_id === c.campaign);
    const sum = (f: (m: (typeof own)[number]) => number) => own.reduce((t, m) => t + Number(f(m)), 0);
    const impressions = own.length ? sum((m) => m.impressions) : null;
    const clicks = own.length ? sum((m) => m.clicks) : null;
    // Outra moeda não é somada: o gasto fica desconhecido, não zero.
    const currency = own.length ? [...new Set(own.map((m) => m.currency))].join(", ") : null;
    const brlOnly = currency === "BRL";
    const costCents = brlOnly ? c.adSpendCents : null;
    const leads: FunnelLead[] | null = report.can.pipeline
      ? report.leads.filter((l) => l.attributed_origin?.campaign_id === c.campaign).map((l) => {
        const x = l as typeof l & { created_at: string };
        return {
          created_at: x.created_at, qualified_at: l.qualified_at, won_at: l.won_at, quoted_at: quotedAt.get(l.id) ?? null,
          form: Boolean((l.attributed_origin as { form_id?: string } | null)?.form_id),
          outside_window: (l as { outside_window?: boolean }).outside_window,
        };
      })
      : null;
    const indicators: Indicators = brlOnly || !own.length ? c
      : { ...c, adSpendCents: null, spendCents: null, cacCents: null, cplCents: null, cpqlCents: null, roas: null, contributionCents: null };
    return {
      campaign: c.campaign, impressions, clicks, currency,
      ctr: impressions === null ? null : rate(clicks!, impressions),
      cpcCents: costCents === null || !clicks ? null : Math.round(costCents / clicks),
      quoted: leads ? leads.filter((l) => l.quoted_at).length : null,
      indicators,
      diagnoses: diagnose({ delivery: { impressions: impressions ?? 0, clicks: clicks ?? 0, costCents }, leads, marginCents: indicators.marginCents, now }),
    };
  });
  const paid = ["google_ads", "instagram_ads", "meta_ads"];
  return {
    can: report.can, rows, outsideWindow: report.outsideWindow,
    /** Leads pagos sem campanha reconhecida: o custo por lead das campanhas fica maior do que o real. */
    paidWithoutCampaign: report.leads.filter((l) => paid.includes(l.attributed_origin?.channel ?? "") && !l.attributed_origin?.campaign_id).length,
    unknownOrigin: report.leads.filter((l) => !l.attributed_origin?.channel || l.attributed_origin.channel === "unknown").length,
  };
}
