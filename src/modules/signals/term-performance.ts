/**
 * Aprendizado contínuo das pesquisas (pedido do dono, 03/01/2027, ampliado em 03/01/2027): taxa de
 * sucesso por termo da biblioteca, agora por resultado COMERCIAL (leads A válidos, demanda explícita,
 * contato útil, diversidade, falso-positivo/duplicidade, custo por oportunidade qualificada, feedback
 * do dono, orçamento/venda), não só volume de achados — pesquisa que só acha patrocinadores de um único
 * evento não pontua bem sozinha (ver diversityRatio). Licitação (public_purchase) fica sempre separada:
 * nunca soma a validLeadsA/qualifiedOpportunities nem entra no commercialScore do termo.
 *
 * research_runs não guarda o id do termo (só o texto resolvido "request"): resolveTerm() com a data da
 * própria execução refaz a ligação. signals não guarda o id da execução que o gerou: a mesma janela de
 * tempo entre esta execução e a próxima (usada em /sinais/pesquisas) liga sinal a termo.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { CLUSTER_A_CUTOFF, hasSufficientEvidence } from "@/modules/intel/rules";
import { LIBRARY, resolveTerm, type LibraryTerm } from "./prospecting-library";

export type RunRow = { request: string; found: number; added: number; duplicates: number; cost_micros: number | null; created_at: string };
export type SignalRow = {
  collected_at: string; kind: string; company_name: string; occurs_on: string | null; status: string;
  dismiss_reason: string | null; priority: number | null; fact_level: string; source_url: string | null;
  opportunity_id: string | null; history: { action?: string; note?: string }[] | null;
};
export type OpportunityRow = { id: string; won_at: string | null };

/** Pedido do dono: descarte manual por esses motivos é falso positivo, nunca "Duplicado" (isso é deduplicação, não erro de achado). */
const FALSE_POSITIVE_REASONS = new Set(["Informação incorreta", "Não indica necessidade", "Fora do perfil", "Outro"]);
const EXPLICIT_DEMAND_KINDS = new Set(["ad_lead", "inbound"]);

export type TermStat = {
  id: string; category: string; front: LibraryTerm["front"]; queries: number; found: number; added: number;
  duplicates: number; costMicros: number;
  /** achados salvos / consultas feitas — mantido por compatibilidade, não é mais a chave do ranking. */
  yield: number;
  /** Só oportunidades privadas (kind != public_purchase): licitação fica em publicTenders, nunca aqui. */
  validLeadsA: number; qualifiedOpportunities: number;
  publicTenders: number; publicTendersReady: number;
  explicitDemands: number; usefulContacts: number;
  distinctCompanies: number; distinctOccasions: number; diversityRatio: number;
  falsePositives: number; feedbackMentions: number;
  budgetsGenerated: number; salesWon: number;
};
export type ScoredTermStat = TermStat & {
  /** Composto de ranking (pedido do dono): pondera tudo acima, não só volume. Usado por pickTerms. */
  score: number;
};

function matchTermId(request: string, createdAt: string): string | null {
  const day = createdAt.slice(0, 10);
  for (const term of LIBRARY) if (resolveTerm(term, day) === request) return term.id;
  return null;
}

function hasUsefulContact(history: { action?: string; note?: string }[] | null): boolean {
  const last = [...(history ?? [])].reverse().find((h) => h.action === "enrichment");
  if (!last?.note) return false;
  try {
    const contacts = JSON.parse(last.note) as { channel: string }[];
    return contacts.some((c) => c.channel === "email" || c.channel === "phone");
  } catch {
    return false;
  }
}

/**
 * Composto de ranking: 30% leads A válidos (comercial privado), 20% demanda explícita, 15% contato
 * útil, 15% diversidade (penaliza achar vários do mesmo evento/empresa), 10% custo por oportunidade
 * qualificada (invertido: mais barato pontua mais), 5% feedback comercial, 5% orçamento/venda.
 * Falso-positivo e duplicidade entram como penalidade direta, não como peso positivo.
 */
function commercialScore(s: TermStat): number {
  if (s.added === 0) return 0;
  const leadsA = (s.validLeadsA / s.added) * 30;
  const explicit = (s.explicitDemands / s.added) * 20;
  const contacts = (s.usefulContacts / s.added) * 15;
  const diversity = s.diversityRatio * 15;
  const costPerQualified = s.qualifiedOpportunities > 0 ? s.costMicros / s.qualifiedOpportunities : s.costMicros || 1;
  const costScore = s.qualifiedOpportunities > 0 ? Math.min(10, (50_000_000 / Math.max(costPerQualified, 1)) * 10) : 0;
  const feedback = Math.min(5, s.feedbackMentions * 2.5);
  const commercial = Math.min(5, (s.budgetsGenerated + s.salesWon * 2) * 2.5);
  const penalty = (s.falsePositives + s.duplicates) * 2;
  return Math.max(0, leadsA + explicit + contacts + diversity + costScore + feedback + commercial - penalty);
}

/** Pura: agrega linhas já lidas de research_runs + signals + opportunities. Sem correspondência, a execução fica fora (termo livre, fora da biblioteca). */
export function aggregateTermPerformance(runs: RunRow[], signals: SignalRow[], opportunities: OpportunityRow[]): ScoredTermStat[] {
  const sortedRuns = [...runs].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const wonByOpportunity = new Map(opportunities.map((o) => [o.id, o.won_at != null] as const));
  const byId = new Map<string, TermStat>();

  const findRunIndexFor = (collectedAt: string) => {
    for (let i = sortedRuns.length - 1; i >= 0; i--) if (sortedRuns[i].created_at <= collectedAt) return i;
    return -1;
  };

  for (const run of sortedRuns) {
    const id = matchTermId(run.request, run.created_at);
    if (!id) continue;
    const term = LIBRARY.find((t) => t.id === id);
    if (!term) continue;
    const stat = byId.get(id) ?? {
      id, category: term.category, front: term.front, queries: 0, found: 0, added: 0, duplicates: 0, costMicros: 0, yield: 0,
      validLeadsA: 0, qualifiedOpportunities: 0, publicTenders: 0, publicTendersReady: 0, explicitDemands: 0, usefulContacts: 0,
      distinctCompanies: 0, distinctOccasions: 0, diversityRatio: 0, falsePositives: 0, feedbackMentions: 0, budgetsGenerated: 0, salesWon: 0,
    };
    stat.queries += 1;
    stat.found += run.found;
    stat.added += run.added;
    stat.duplicates += run.duplicates;
    stat.costMicros += run.cost_micros ?? 0;
    byId.set(id, stat);
  }

  // Cada sinal pertence à execução mais recente com created_at <= collected_at (mesma regra de /sinais/pesquisas).
  const companiesByTerm = new Map<string, Set<string>>();
  const occasionsByTerm = new Map<string, Set<string>>();
  for (const sig of signals) {
    const runIdx = findRunIndexFor(sig.collected_at);
    if (runIdx < 0) continue;
    const id = matchTermId(sortedRuns[runIdx].request, sortedRuns[runIdx].created_at);
    if (!id) continue;
    const stat = byId.get(id);
    if (!stat) continue;

    if (sig.kind === "public_purchase") {
      stat.publicTenders += 1;
      if (sig.occurs_on != null) stat.publicTendersReady += 1;
      continue; // nunca soma a métricas comerciais privadas.
    }
    const ready = hasSufficientEvidence({ kind: sig.kind as never, occursOn: sig.occurs_on, factLevel: sig.fact_level as never, sourceUrl: sig.source_url });
    const prio = sig.priority ?? 0;
    if (ready && prio >= CLUSTER_A_CUTOFF) stat.validLeadsA += 1;
    if (prio >= 40) stat.qualifiedOpportunities += 1;
    if (EXPLICIT_DEMAND_KINDS.has(sig.kind)) stat.explicitDemands += 1;
    if (hasUsefulContact(sig.history)) stat.usefulContacts += 1;
    if (sig.status === "dismissed" && sig.dismiss_reason != null && FALSE_POSITIVE_REASONS.has(sig.dismiss_reason)) stat.falsePositives += 1;
    if ((sig.history ?? []).some((h) => h.action === "feedback")) stat.feedbackMentions += 1;
    if (sig.opportunity_id != null) {
      stat.budgetsGenerated += 1;
      if (wonByOpportunity.get(sig.opportunity_id)) stat.salesWon += 1;
    }
    companiesByTerm.set(id, (companiesByTerm.get(id) ?? new Set()).add(sig.company_name));
    occasionsByTerm.set(id, (occasionsByTerm.get(id) ?? new Set()).add(`${sig.company_name}|${sig.occurs_on ?? sig.kind}`));
  }

  return [...byId.values()].map((s) => {
    s.distinctCompanies = companiesByTerm.get(s.id)?.size ?? 0;
    s.distinctOccasions = occasionsByTerm.get(s.id)?.size ?? 0;
    // Pedido do dono: achar vários do MESMO evento (poucas empresas/ocasiões distintas) não deve
    // pontuar como excelente — diversityRatio pune concentração.
    s.diversityRatio = s.added > 0 ? s.distinctOccasions / s.added : 0;
    s.yield = s.queries ? s.added / s.queries : 0;
    return { ...s, score: commercialScore(s) };
  }).sort((a, b) => b.score - a.score);
}

export async function termPerformance(db: SupabaseClient, workspaceId: string, sinceIso: string): Promise<ScoredTermStat[]> {
  const runsRes = await db.from("research_runs").select("id,request,found,added,duplicates,cost_micros,created_at")
    .eq("workspace_id", workspaceId).eq("status", "done").gte("created_at", sinceIso);
  if (runsRes.error) throw new Error(runsRes.error.message);
  const signalsRes = await db.from("signals")
    .select("collected_at,kind,company_name,occurs_on,status,dismiss_reason,priority,fact_level,source_url,opportunity_id,history")
    .eq("workspace_id", workspaceId).gte("collected_at", sinceIso);
  if (signalsRes.error) throw new Error(signalsRes.error.message);
  const opportunityIds = [...new Set((signalsRes.data as SignalRow[]).map((s) => s.opportunity_id).filter((v): v is string => v != null))];
  let opportunities: OpportunityRow[] = [];
  if (opportunityIds.length) {
    const oppRes = await db.from("opportunities").select("id,won_at").eq("workspace_id", workspaceId).in("id", opportunityIds);
    if (oppRes.error) throw new Error(oppRes.error.message);
    opportunities = oppRes.data as OpportunityRow[];
  }
  return aggregateTermPerformance(runsRes.data as RunRow[], signalsRes.data as SignalRow[], opportunities);
}
