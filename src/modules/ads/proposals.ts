/**
 * Propostas de mudança, só a partir de métricas reais com amostra mínima. Puro. Cada uma traz antes,
 * depois, hipótese e limite; nenhuma é aplicada sozinha. Público fica em audience.ts, com dado lido na hora.
 */
import { LIMITS, type MetricRow, type Recommendation, type TermRow } from "./recommend";
import { googleSpecSchema, parseKeyword, type Channel } from "./spec";

export const PROPOSAL = { budgetLeads: 5, budgetDays: 7, step: 0.2, ctrRatio: 1.5, pauseClicks: 3 * LIMITS.pageClicks, freshDays: 3 };
export type CampaignInfo = { external_id: string; channel: Channel; daily_budget_cents: number; spec: unknown; name: string };

const money = (c: number) => `R$ ${(c / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2 })}`;
const pct = (v: number) => `${(v * 100).toFixed(2).replace(".", ",")}%`;
const norm = (s: string) => parseKeyword(s).text.toLowerCase().replace(/\s+/g, " ");

export function propose(input: {
  metrics: (MetricRow & { day?: string })[]; terms: TermRow[]; leads: Map<string, number>; gaps?: Set<string>;
  campaigns: CampaignInfo[];
  /** Dia de hoje (AAAA-MM-DD). Sem ele não se sugere pausa: não dá para saber se o dado é recente. */
  today?: string;
  /** Há peça de texto aprovada no estúdio para usar como variante. */
  hasPiece: boolean;
  /** Margem do catálogo e campanhas cuja margem não cobre a mídia. Ausente = não informada. */
  margin?: { label: string; blocked: boolean; losing: Set<string> };
}): Recommendation[] {
  const out: Recommendation[] = [];
  const real = input.metrics.filter((m) => m.currency === "BRL" && m.source !== "demo");
  const channelOf = new Map(real.map((r) => [r.campaign_external_id, r.channel]));
  const tracked = new Set([...input.leads].filter(([, n]) => n > 0).map(([id]) => channelOf.get(id)));

  for (const c of input.campaigns) {
    const id = c.external_id;
    const push = (kind: string, subject: string, title: string, sample: number, risk: Recommendation["risk"],
      evidence: { antes: string; depois: string; hipotese: string; limite: string } & Record<string, unknown>) =>
      out.push({
        kind, campaignExternalId: id, title: `${c.name}: ${title}`, evidence, sample_size: sample, risk, confidence: "low",
        window_days: LIMITS.windowDays, dedupe_key: `${kind}:${id}:${subject}`.slice(0, 300),
      });
    const rows = real.filter((r) => r.campaign_external_id === id);
    const spec = c.channel === "google_search" ? googleSpecSchema.safeParse(c.spec).data : undefined;

    if (spec) {
      const known = new Set([...spec.negatives, ...spec.adGroups.flatMap((g) => [...g.keywords, ...g.negatives])].map(norm));
      const terms = new Map<string, { clicks: number; conversions: number }>();
      for (const t of input.terms.filter((x) => x.campaign_external_id === id && x.source !== "demo")) {
        const p = terms.get(norm(t.term)) ?? { clicks: 0, conversions: 0 };
        terms.set(norm(t.term), { clicks: p.clicks + Number(t.clicks), conversions: p.conversions + Number(t.conversions) });
      }
      for (const [term, t] of terms) {
        if (known.has(term) || t.conversions <= 0 || t.clicks < LIMITS.termClicks) continue;
        push("keyword", term, `testar a palavra-chave "${term}"`, t.clicks, "low", {
          antes: "termo aparece só na pesquisa", depois: `palavra exata [${term}]`, cliques: t.clicks, conversoes: t.conversions,
          hipotese: "controlar o lance de um termo que já converteu", limite: "uma palavra por vez, em correspondência exata",
        });
      }
    }

    const clicks = rows.reduce((t, r) => t + Number(r.clicks), 0);
    const cost = rows.reduce((t, r) => t + Number(r.cost_cents), 0);
    const days = new Set(rows.flatMap((r) => (r.day ? [String(r.day)] : []))).size;
    const leads = input.leads.get(id) ?? 0;
    const daily = Number(c.daily_budget_cents);
    if (clicks >= LIMITS.pageClicks && daily > 0) {
      const base = { cliques: clicks, leads, gasto: money(cost) };
      // Sem lead só vale como desperdício onde o rastreamento já provou funcionar.
      // Gasto recente, e não o status do Radar: a ativação é feita no gerenciador e aqui pode seguir "pausada".
      const newest = rows.filter((r) => Number(r.cost_cents) > 0).map((r) => String(r.day ?? "").slice(0, 10)).sort().at(-1);
      const fresh = !!input.today && !!newest && Date.parse(input.today) - Date.parse(newest) <= PROPOSAL.freshDays * 86_400_000;
      if (!leads && fresh && clicks >= PROPOSAL.pauseClicks
        && tracked.has(c.channel) && !input.gaps?.has(c.channel)) {
        push("pause", "", "pausar a campanha, que gasta sem trazer lead", clicks, "high", {
          ...base, antes: "campanha gastando", depois: "campanha pausada", dados_ate: newest,
          hipotese: "o gasto não está gerando contato identificado", limite: "só com autorização vigente e aprovação; reativar pede nova aprovação",
        });
      } else if (!leads && tracked.has(c.channel) && !input.gaps?.has(c.channel)) {
        const next = Math.round(daily * (1 - PROPOSAL.step));
        push("budget", "down", "reduzir a verba diária enquanto não há lead", clicks, "medium", {
          ...base, antes: money(daily), depois: money(next), hipotese: "o gasto atual não está gerando contato identificado",
          limite: "no máximo 20% por vez; reveja a página de destino antes",
        });
        if (spec && spec.cpcBidCents > 0) {
          push("bid", "", "reduzir o lance máximo por clique", clicks, "medium", {
            ...base, antes: money(spec.cpcBidCents), depois: money(Math.round(spec.cpcBidCents * (1 - PROPOSAL.step))),
            hipotese: "pagar menos por clique sem conversão", limite: "no máximo 20% por vez; o volume de cliques pode cair",
          });
        }
      } else if (leads >= PROPOSAL.budgetLeads && days >= PROPOSAL.budgetDays && cost >= 0.9 * daily * days
        // Margem conhecida que não paga a mídia: não se propõe gastar mais.
        && !input.margin?.blocked && !input.margin?.losing.has(id)) {
        push("budget", "up", "avaliar aumento da verba diária", clicks, "high", {
          ...base, margem: input.margin?.label ?? "margem não informada", custo_por_lead: money(Math.round(cost / leads)), antes: money(daily), depois: money(Math.round(daily * (1 + PROPOSAL.step))),
          hipotese: "a verba vem sendo consumida e há leads; mais verba pode trazer mais deles, sem garantia",
          limite: "no máximo 20% por vez, dentro da autorização e do teto mensal",
        });
      }
    }

    const creatives = new Map<string, { imp: number; clicks: number }>();
    for (const r of rows.filter((x) => x.creative_key)) {
      const p = creatives.get(r.creative_key) ?? { imp: 0, clicks: 0 };
      creatives.set(r.creative_key, { imp: p.imp + Number(r.impressions), clicks: p.clicks + Number(r.clicks) });
    }
    const sampled = [...creatives].filter(([, v]) => v.imp >= LIMITS.creativeImpressions)
      .map(([key, v]) => ({ key, ...v, ctr: v.clicks / v.imp })).sort((a, b) => b.ctr - a.ctr);
    const best = sampled[0], worst = sampled.at(-1)!;
    const impressions = rows.reduce((t, r) => t + Number(r.impressions), 0);
    if (sampled.length >= 2 && best.clicks >= LIMITS.termClicks && best.ctr >= worst.ctr * PROPOSAL.ctrRatio) {
      push("copy", worst.key, `usar o texto do anúncio ${best.key} como base no lugar do ${worst.key}`, best.imp + worst.imp, "low", {
        antes: `anúncio ${worst.key}: ${pct(worst.ctr)} de cliques`, depois: `texto baseado no ${best.key}: ${pct(best.ctr)}`,
        hipotese: "a mensagem com mais cliques interessa mais a este público", limite: "cliques não são pedidos; confira os leads",
      });
    } else if (sampled.length < 2 && impressions >= 2 * LIMITS.creativeImpressions) {
      push("ab_test", "", "testar uma segunda versão do anúncio", impressions, "low", {
        antes: "um único texto com amostra", depois: input.hasPiece ? "texto atual contra peça aprovada no estúdio" : "crie e aprove uma peça no estúdio para a variante",
        hipotese: "outra mensagem pode receber mais cliques", limite: `compare só após ${LIMITS.creativeImpressions} impressões em cada versão`,
      });
    }
  }
  return out;
}
