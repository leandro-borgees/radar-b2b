/** Recomendações determinísticas de mídia. Puro. Limiares mostrados na tela. */
export const LIMITS = { windowDays: 30, termClicks: 10, pageClicks: 100, creativeImpressions: 1000, leadRate: 0.01 };

export type MetricRow = {
  channel: string; campaign_external_id: string; creative_key: string; currency: string; source: string;
  cost_cents: number; impressions: number; clicks: number;
};
export type TermRow = { campaign_external_id: string; term: string; cost_cents: number; clicks: number; conversions: number; source: string };
export type Recommendation = {
  kind: string; campaignExternalId: string; title: string; evidence: Record<string, unknown>;
  window_days: number; sample_size: number; risk: "low" | "medium" | "high";
  confidence: "insufficient" | "low" | "medium" | "high"; dedupe_key: string;
};

const money = (c: number) => `R$ ${(c / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2 })}`;
const add = <K>(map: Map<K, { cost: number; imp: number; clicks: number }>, key: K, r: MetricRow) => {
  const t = map.get(key) ?? { cost: 0, imp: 0, clicks: 0 };
  map.set(key, { cost: t.cost + Number(r.cost_cents), imp: t.imp + Number(r.impressions), clicks: t.clicks + Number(r.clicks) });
};

export function recommend(input: {
  metrics: MetricRow[]; terms: TermRow[];
  /** Leads do CRM por ID externo de campanha, na mesma janela. */
  leads: Map<string, number>; names?: Map<string, string>;
  /** Canais de mídia com lead pago sem campanha identificada. */
  gaps?: Set<string>;
}): Recommendation[] {
  const out: Recommendation[] = [];
  const name = (id: string) => input.names?.get(id) ?? id;
  const push = (kind: string, campaign: string, subject: string, r: Pick<Recommendation, "title" | "evidence" | "sample_size" | "risk" | "confidence">) =>
    out.push({ ...r, kind, campaignExternalId: campaign, window_days: LIMITS.windowDays, dedupe_key: `${kind}:${campaign}:${subject}`.slice(0, 300) });

  const terms = new Map<string, TermRow>();
  for (const t of input.terms.filter((x) => x.source !== "demo")) {
    const key = JSON.stringify([t.campaign_external_id, t.term.toLowerCase()]);
    const p = terms.get(key);
    terms.set(key, {
      ...t, cost_cents: Number(t.cost_cents) + (p?.cost_cents ?? 0), clicks: Number(t.clicks) + (p?.clicks ?? 0),
      conversions: Number(t.conversions) + (p?.conversions ?? 0),
    });
  }
  for (const t of terms.values()) {
    if (t.conversions > 0 || t.clicks < LIMITS.termClicks || t.cost_cents <= 0) continue;
    push("negative_term", t.campaign_external_id, t.term.toLowerCase(), {
      title: `Avaliar negativar "${t.term}" em ${name(t.campaign_external_id)}: ${t.clicks} cliques, ${money(t.cost_cents)}, sem conversão registrada`,
      evidence: { campaign: t.campaign_external_id, term: t.term, clicks: t.clicks, cost_cents: t.cost_cents, conversions: 0 },
      sample_size: t.clicks, risk: "medium", confidence: t.clicks >= 3 * LIMITS.termClicks ? "medium" : "low",
    });
  }

  const campaigns = new Map<string, { cost: number; imp: number; clicks: number }>();
  const creatives = new Map<string, { cost: number; imp: number; clicks: number }>();
  for (const r of input.metrics.filter((x) => x.currency === "BRL" && x.source !== "demo")) {
    add(campaigns, r.campaign_external_id, r);
    if (r.creative_key) add(creatives, JSON.stringify([r.campaign_external_id, r.creative_key]), r);
  }
  // Só há prova de rastreamento no canal que já identificou campanha e não tem lead solto.
  const channelOf = new Map(input.metrics.map((r) => [r.campaign_external_id, r.channel]));
  const tracked = new Set([...input.leads].filter(([, n]) => n > 0).map(([id]) => channelOf.get(id)));
  for (const [id, c] of campaigns) {
    const leads = input.leads.get(id) ?? 0;
    const evidence = { campaign: id, clicks: c.clicks, impressions: c.imp, cost_cents: c.cost, leads };
    if (c.clicks < LIMITS.pageClicks) {
      push("sample", id, "", {
        title: `${name(id)}: amostra insuficiente (${c.clicks} de ${LIMITS.pageClicks} cliques)`,
        evidence: { ...evidence, falta: `verba e lance exigem ${LIMITS.pageClicks} cliques; texto e teste A/B, ${LIMITS.creativeImpressions} impressões` },
        sample_size: c.clicks, risk: "low", confidence: "insufficient",
      });
    } else if (!leads && (!tracked.has(channelOf.get(id)) || input.gaps?.has(channelOf.get(id)!))) {
      push("tracking", id, "", {
        title: `${name(id)}: há falha ou falta de identificação de campanha nos leads. Confira UTMs e formulários antes de concluir desperdício`,
        evidence, sample_size: c.clicks, risk: "low", confidence: "low",
      });
    } else if (!leads) {
      push("waste", id, "", {
        title: `${name(id)}: ${money(c.cost)} e ${c.clicks} cliques sem nenhum lead identificado`,
        evidence, sample_size: c.clicks, risk: "high", confidence: c.clicks >= 3 * LIMITS.pageClicks ? "medium" : "low",
      });
    } else if (leads / c.clicks < LIMITS.leadRate) {
      push("landing_page", id, "", {
        title: `${name(id)}: revisar a página de destino (${leads} lead(s) em ${c.clicks} cliques)`,
        evidence, sample_size: c.clicks, risk: "medium", confidence: "low",
      });
    }
  }
  for (const [key, c] of creatives) {
    const [id, creative] = JSON.parse(key) as [string, string];
    const all = campaigns.get(id)!;
    if (c.imp < LIMITS.creativeImpressions || all.imp - c.imp < LIMITS.creativeImpressions) continue;
    const ctr = c.clicks / c.imp, rest = (all.clicks - c.clicks) / (all.imp - c.imp);
    if (ctr >= rest / 2) continue;
    push("creative", id, creative, {
      title: `${name(id)}: anúncio ${creative} com menos da metade da taxa de cliques dos demais`,
      evidence: { campaign: id, creative, ctr, others_ctr: rest, impressions: c.imp },
      sample_size: c.imp, risk: "low", confidence: "low",
    });
  }
  return out;
}
