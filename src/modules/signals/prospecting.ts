/**
 * Orquestração autônoma da prospecção sob demanda: roda `runResearch` (já existente) termo a termo
 * sobre a biblioteca das duas frentes, sem aprovação por consulta. Para por orçamento, por cota
 * diária/mensal esgotada, ou por falta de termo elegível. Erro de uma fonte não trava os demais.
 */
import type { FoundItem } from "@/modules/signals/ai-search";
import { dedupeKey } from "@/modules/signals/signal";
import { recentFeedback } from "@/modules/signals/service";
import type { ResearchDeps, ResearchResult } from "@/modules/intel/research";
import { runResearch } from "@/modules/intel/research";
import type { SearchDeps } from "@/modules/intel/web-search";
import { buildGuidance, hasCommercialEvidence, isCompetitorSite } from "./commercial-knowledge";
import { confirmOccasion, discoverContacts } from "./enrichment";
import { LIBRARY, pickTerms, resolveTerm, type Front } from "./prospecting-library";
import { previewContacts, reclassifyAfterConfirmation } from "./service";
import { termPerformance } from "./term-performance";
import { CLUSTER_A_CUTOFF } from "@/modules/intel/rules";
import type { Kind } from "./signal";

/** Histórico para o aprendizado contínuo de pickTerms: 90 dias é bastante para pesar sem ficar preso a uma rodada ruim isolada. */
const PERFORMANCE_WINDOW_DAYS = 90;

export type ProspectingOptions = { front?: Front | "all"; budget?: number };
export type TermOutcome = {
  term: string; status: "done" | "error"; found: number; added: number; duplicates: number; error?: string;
  /** true quando o próprio termo pede site:linkedin.com — não um resultado que por acaso veio de lá. */
  linkedinTargeted: boolean;
  /** Resultados efetivamente em linkedin.com; quando linkedinTargeted e isto é 0, "found" veio de outro domínio — nunca conflar os dois. */
  linkedinFound: number;
};
export type ProspectingReport = {
  terms: TermOutcome[];
  totals: { queries: number; found: number; added: number; duplicates: number; errors: number; fromLinkedin: number;
    /** Quantas consultas que miravam site:linkedin.com não trouxeram nenhum resultado desse domínio (pedido do dono, 03/01/2027). */
    linkedinZeroResults: number };
  /** A/B/C só da prospecção comercial privada — licitações públicas têm contagem própria (ver publicPurchase). */
  commercial: { A: number; B: number; C: number };
  /** Licitações não entram no A/B/C comercial: aqui é "quantas" e "quantas com prazo ainda aberto hoje". */
  publicPurchase: { total: number; open: number };
  /** Sinais descartados automaticamente por a "empresa" ser o nome da própria feira, não um prospect real. */
  dismissedNoise: number;
  /**
   * Investigação complementar automática (pedido do dono, 03/01/2027): não é por sinal, é sobre os
   * de maior potencial comercial desta rodada — respeita o próprio orçamento de busca.
   */
  investigation: { attempted: number; confirmed: number; reclassified: number };
  /** Enriquecimento automático de contato dos leads mais fortes (pedido do dono, 01/01/2027): também com orçamento próprio reservado. */
  enrichment: { attempted: number; found: number };
  stoppedReason: "budget" | "quota" | "library_exhausted";
};

/**
 * Frações do orçamento de buscas reservadas à investigação e ao enriquecimento de contato (pedido do
 * dono, 01/01/2027: "o agente não poderá consumir toda a capacidade disponível apenas descobrindo
 * empresas"). Reservadas ANTES da descoberta — não é só um teto calculado depois, o orçamento de
 * descoberta já sai descontado das duas.
 */
const INVESTIGATION_BUDGET_RATIO = 0.15;
const INVESTIGATION_MAX = 5;
const ENRICHMENT_BUDGET_RATIO = 0.15;
const ENRICHMENT_MAX = 5;
const reservedBudget = (budget: number, ratio: number, max: number) => Math.min(max, Math.max(0, Math.floor(budget * ratio)));
/** Falta pouco para A (mas ainda não chegou): essa faixa é o que mais vale confirmar. */
const NEAR_CLUSTER_A = CLUSTER_A_CUTOFF - 15;

export type InvestigationCandidate = { id: string; kind: string; priority: number | null; factLevel: string;
  occursOn: string | null; sourceUrl: string | null; score: number | null; evidence: string | null };

/**
 * Prioriza quem vale a busca extra: B perto de A, demanda explícita (ad_lead), ocasião futura com
 * boa compatibilidade ainda não confirmada, ou evidência promissora mas incompleta (sem data/fonte).
 * Nunca investiga todo mundo — é por isso que existe limite, não é "quanto mais, melhor".
 */
export function selectForInvestigation(candidates: InvestigationCandidate[], limit: number): InvestigationCandidate[] {
  const worthInvestigating = (c: InvestigationCandidate) =>
    (c.priority != null && c.priority >= NEAR_CLUSTER_A && c.priority < CLUSTER_A_CUTOFF) ||
    c.kind === "ad_lead" ||
    (c.factLevel !== "confirmed" && c.score != null && c.score >= 60) ||
    (c.sourceUrl != null && (c.occursOn == null || c.factLevel === "hypothesis"));
  const score = (c: InvestigationCandidate) => (c.priority ?? 0) + (c.kind === "ad_lead" ? 20 : 0) + (c.score ?? 0) / 4;
  return candidates.filter(worthInvestigating).sort((a, b) => score(b) - score(a)).slice(0, limit);
}

async function autoInvestigate(deps: ResearchDeps, startedAt: string, budget: number): Promise<ProspectingReport["investigation"]> {
  const limit = reservedBudget(budget, INVESTIGATION_BUDGET_RATIO, INVESTIGATION_MAX);
  const result = { attempted: 0, confirmed: 0, reclassified: 0 };
  if (!limit) return result;
  const { data, error } = await deps.db.from("signals")
    .select("id,kind,priority,fact_level,occurs_on,source_url,score,evidence,company_name,description,city")
    .eq("workspace_id", deps.workspaceId).in("status", ["new", "needs_review"]).gte("collected_at", startedAt);
  if (error) throw new Error(error.message);
  type Row = { id: string; kind: string; priority: number | null; fact_level: string; occurs_on: string | null;
    source_url: string | null; score: number | null; evidence: string | null; company_name: string; description: string; city: string | null };
  const rows = (data ?? []) as Row[];
  const picked = selectForInvestigation(rows.map((r) => ({ id: r.id, kind: r.kind, priority: r.priority,
    factLevel: r.fact_level, occursOn: r.occurs_on, sourceUrl: r.source_url, score: r.score, evidence: r.evidence })), limit);
  for (const c of picked) {
    const row = rows.find((r) => r.id === c.id)!;
    const outcome = await confirmOccasion(deps.search, { companyName: row.company_name, kind: row.kind,
      description: row.description, occursOn: row.occurs_on, city: row.city });
    if ("error" in outcome) continue; // sem provedor/cota: não trava o resto da rodada
    result.attempted++;
    const applied = await reclassifyAfterConfirmation(deps.db, deps.workspaceId, c.id, deps.userId, outcome);
    if (outcome.occasionConfirmed) result.confirmed++;
    if (applied.reclassified) result.reclassified++;
  }
  return result;
}

export type EnrichmentCandidate = { id: string; priority: number | null; status: string; factLevel: string; sourceUrl: string | null };

/** Só os leads com fato confirmado e sem contato útil ainda — sem isso, enriquecer não ajuda em nada. */
export function selectForEnrichment(candidates: EnrichmentCandidate[], limit: number): EnrichmentCandidate[] {
  return candidates
    .filter((c) => c.factLevel === "confirmed" && c.sourceUrl != null && c.status !== "accepted")
    .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))
    .slice(0, limit);
}

/**
 * Enriquecimento automático dos leads mais fortes (pedido do dono, 01/01/2027): roda dentro do
 * próprio orçamento reservado, nunca consumindo o que sobrou da descoberta. `economySearch`, quando
 * informado, é o mesmo workspace em nível econômico (Haiku) — ausente, cai no mesmo `deps.search`
 * nos dois papéis (sem quebrar quem ainda não passa o par).
 */
async function autoEnrichContacts(deps: ResearchDeps & { economySearch?: SearchDeps }, startedAt: string, budget: number): Promise<ProspectingReport["enrichment"]> {
  const limit = reservedBudget(budget, ENRICHMENT_BUDGET_RATIO, ENRICHMENT_MAX);
  const result = { attempted: 0, found: 0 };
  if (!limit) return result;
  const { data, error } = await deps.db.from("signals")
    .select("id,kind,priority,status,fact_level,source_url,company_name,company_domain,city,description,evidence")
    .eq("workspace_id", deps.workspaceId).in("status", ["new", "needs_review"]).gte("collected_at", startedAt);
  if (error) throw new Error(error.message);
  type Row = { id: string; kind: Kind; priority: number | null; status: string; fact_level: string; source_url: string | null;
    company_name: string; company_domain: string | null; city: string | null; description: string; evidence: string | null };
  const rows = (data ?? []) as Row[];
  const picked = selectForEnrichment(rows.map((r) => ({ id: r.id, priority: r.priority, status: r.status, factLevel: r.fact_level, sourceUrl: r.source_url })), limit);
  for (const c of picked) {
    const row = rows.find((r) => r.id === c.id)!;
    const outcome = await discoverContacts({ economy: deps.economySearch ?? deps.search, standard: deps.search },
      { name: row.company_name, domain: row.company_domain, city: row.city, kind: row.kind, storedText: `${row.description} ${row.evidence ?? ""}` });
    if ("error" in outcome) continue; // sem provedor/cota: não trava o resto da rodada
    result.attempted++;
    if (outcome.candidates.length) {
      result.found++;
      await previewContacts(deps.db, deps.workspaceId, c.id, deps.userId, outcome.candidates);
    }
  }
  return result;
}

const DEFAULT_BUDGET = 20;
const RECENT_DAYS = 7;
/**
 * kind=fair: o campo "empresa" é sempre o nome da feira/evento em si (ex. "Expo Revestir"), nunca
 * uma empresa — confirmado na homologação real (01/01/2027): os 8 sinais `fair` encontrados eram
 * exatamente isso, de páginas-calendário de feiras. "Uma feira existir não é suficiente para gerar
 * um lead." kind=organizer É descartado como calendário genérico, A MENOS que haja evidência de
 * necessidade comercial (patrocínio, brindes para participantes, material promocional etc.) — o
 * dono pediu para não descartar organizador incondicionalmente. sponsor fica sempre fora da
 * checagem: esse kind já nomeia a marca patrocinadora, uma empresa real.
 */
const itemHasCommercialEvidence = (item: FoundItem) => hasCommercialEvidence(`${item.description} ${item.evidence ?? ""}`);
/**
 * Erros que não são do termo pesquisado, e sim do orçamento/pausa da operação inteira: se um
 * termo bateu nisso, o próximo vai bater igual. Parar a execução, não gastar tentando os outros.
 * Cobre: cota de pesquisas (intel/quota.ts), limite de tokens de IA (intel/web-search.ts) e
 * pausa de emergência (maintenance/emergency.ts).
 */
const isQuotaError = (message: string) =>
  message.includes("Cota") || message.includes("Limite de IA") || message.includes("pausa de emergência");

/** --budget N: nenhum argumento usa o máximo; 0 significa "nenhuma consulta", nunca o padrão. */
export function parseBudget(raw: string | undefined, max: number): number {
  if (raw === undefined) return max;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new Error(`--budget inválido: "${raw}". Use um inteiro >= 0.`);
  return Math.min(n, max);
}

const linkedinHost = (url: string | null) => {
  try {
    return url != null && new URL(url).hostname.includes("linkedin.com");
  } catch {
    return false;
  }
};

/** Uma feira é sempre só o evento; um organizador, só quando não há evidência de necessidade comercial. */
export function detectDirectoryNoise(items: FoundItem[]): FoundItem[] {
  return items.filter((item) => item.kind === "fair" || (item.kind === "organizer" && !itemHasCommercialEvidence(item)));
}

/** Concorrente oferecendo (não comprador procurando) só é ruído nas consultas de demanda explícita. */
export function detectCompetitorNoise(items: FoundItem[], front: Front | "all"): FoundItem[] {
  if (front !== "explicit") return [];
  return items.filter((item) => isCompetitorSite(item.sourceUrl));
}

async function dismissNoise(deps: ResearchDeps, items: FoundItem[], reason: string): Promise<number> {
  if (!items.length) return 0;
  const keys = items.map((i) => dedupeKey(i));
  const { data, error } = await deps.db.from("signals").select("id,status").eq("workspace_id", deps.workspaceId).in("dedupe_key", keys);
  if (error) throw new Error(error.message);
  const ids = ((data ?? []) as { id: string; status: string }[]).filter((r) => r.status === "new").map((r) => r.id);
  for (const id of ids) {
    const { error: updErr } = await deps.db.from("signals")
      .update({ status: "dismissed", dismiss_reason: reason })
      .eq("workspace_id", deps.workspaceId).eq("id", id);
    if (updErr) throw new Error(updErr.message);
  }
  return ids.length;
}

async function recentRequests(deps: ResearchDeps): Promise<Set<string>> {
  const since = new Date(new Date(`${deps.today}T00:00:00Z`).getTime() - RECENT_DAYS * 86_400_000).toISOString();
  const { data, error } = await deps.db.from("research_runs").select("request").eq("workspace_id", deps.workspaceId).gte("created_at", since);
  if (error) throw new Error(error.message);
  return new Set((data ?? []).map((r: { request: string }) => r.request));
}

async function buckets(deps: ResearchDeps, startedAt: string): Promise<Pick<ProspectingReport, "commercial" | "publicPurchase">> {
  const { data, error } = await deps.db.from("signals").select("priority,kind,occurs_on").eq("workspace_id", deps.workspaceId).gte("collected_at", startedAt);
  if (error) throw new Error(error.message);
  const commercial = { A: 0, B: 0, C: 0 };
  const publicPurchase = { total: 0, open: 0 };
  for (const row of (data ?? []) as { priority: number | null; kind: string; occurs_on: string | null }[]) {
    if (row.kind === "public_purchase") {
      publicPurchase.total++;
      if (row.occurs_on != null && row.occurs_on >= deps.today) publicPurchase.open++;
      continue;
    }
    const p = row.priority ?? 0;
    if (p >= 70) commercial.A++;
    else if (p >= 40) commercial.B++;
    else commercial.C++;
  }
  return { commercial, publicPurchase };
}

export async function runProspecting(deps: ResearchDeps & { economySearch?: SearchDeps }, opts: ProspectingOptions = {}): Promise<ProspectingReport> {
  const budget = opts.budget ?? DEFAULT_BUDGET;
  const startedAt = new Date().toISOString();

  // Reserva de orçamento por etapa (pedido do dono, 01/01/2027): descoberta nunca consome o que é da
  // investigação e do enriquecimento — a reserva sai ANTES da fila, não só vira um teto calculado depois.
  const investigationReserve = reservedBudget(budget, INVESTIGATION_BUDGET_RATIO, INVESTIGATION_MAX);
  const enrichmentReserve = reservedBudget(budget, ENRICHMENT_BUDGET_RATIO, ENRICHMENT_MAX);
  const discoveryBudget = Math.max(0, budget - investigationReserve - enrichmentReserve);

  const recent = await recentRequests(deps);
  // Vários ids podem resolver para o mesmo texto de busca (ANEXO A, 03/01/2027: alguns dos 1.460 termos
  // coincidem com termos legados já existentes) — agrupa por texto para excluir TODOS os ids daquele
  // texto quando ele já foi pesquisado recentemente, nunca só o primeiro encontrado.
  const idsByResolved = new Map<string, string[]>();
  for (const t of LIBRARY) {
    const resolved = resolveTerm(t, deps.today);
    idsByResolved.set(resolved, [...(idsByResolved.get(resolved) ?? []), t.id]);
  }
  const exclude = new Set<string>();
  for (const [resolved, ids] of idsByResolved) if (recent.has(resolved)) for (const id of ids) exclude.add(id);

  // Aprendizado contínuo (pedido do dono, 03/01/2027): pesa a seleção pelo rendimento real, reservando espaço para explorar termos novos.
  const since = new Date(new Date(`${deps.today}T00:00:00Z`).getTime() - PERFORMANCE_WINDOW_DAYS * 86_400_000).toISOString();
  const stats = await termPerformance(deps.db, deps.workspaceId, since);
  const performance = new Map(stats.map((s) => [s.id, { queries: s.queries, yield: s.yield, score: s.score }] as const));
  const queue = pickTerms({ front: opts.front ?? "all", budget: discoveryBudget, exclude, performance });
  const terms: TermOutcome[] = [];
  let stoppedReason: ProspectingReport["stoppedReason"] = queue.length < discoveryBudget ? "library_exhausted" : "budget";
  let fromLinkedin = 0;
  let dismissedNoise = 0;

  // Contexto, não regra: últimas avaliações do dono sobre sinais anteriores, só para leitura da IA.
  const feedback = await recentFeedback(deps.db, deps.workspaceId, 10);
  const guidance = buildGuidance() + (feedback.length
    ? `\n\nÚltimas avaliações do dono sobre sinais anteriores (contexto, não muda os critérios acima):\n${feedback.map((f) => `- ${f.note}`).join("\n")}`
    : "");

  for (const term of queue) {
    const query = resolveTerm(term, deps.today);
    const linkedinTargeted = term.template.includes("site:linkedin.com");
    // Validação programática (não só instrução de prompt): marca no próprio texto quando o resultado
    // de uma consulta site:linkedin.com não é, de fato, desse domínio — busca complementar, nunca
    // relatada como achado do LinkedIn (pedido do dono, 03/01/2027).
    const tagItem = linkedinTargeted ? (item: FoundItem) => linkedinHost(item.sourceUrl) ? item
      : { ...item, evidence: [item.evidence, "(busca complementar: a consulta mirava linkedin.com, mas esta fonte é de outro domínio)"]
          .filter(Boolean).join("\n").slice(0, 2000) } : undefined;
    // autoSave: true — o dono autorizou a execução inteira de antemão; não há aprovação por item aqui.
    const result: ResearchResult = await runResearch({ ...deps, autoSave: true, extraGuidance: guidance, tagItem }, query);
    if ("error" in result) {
      if (isQuotaError(result.error)) {
        stoppedReason = "quota";
        break;
      }
      terms.push({ term: query, status: "error", found: 0, added: 0, duplicates: 0, error: result.error, linkedinTargeted, linkedinFound: 0 });
      continue;
    }
    const linkedinFound = result.items.filter((i) => linkedinHost(i.sourceUrl)).length;
    terms.push({ term: query, status: "done", found: result.items.length, added: result.added, duplicates: result.duplicates,
      linkedinTargeted, linkedinFound });
    fromLinkedin += linkedinFound;
    dismissedNoise += await dismissNoise(deps, detectDirectoryNoise(result.items),
      "Calendário genérico de feira/organizador, sem evidência de necessidade comercial.");
    dismissedNoise += await dismissNoise(deps, detectCompetitorNoise(result.items, term.front),
      "Site de um concorrente (oferece brindes), não uma empresa procurando fornecedor.");
  }

  const totals = terms.reduce((a, t) => ({
    queries: a.queries + 1, found: a.found + t.found, added: a.added + t.added,
    duplicates: a.duplicates + t.duplicates, errors: a.errors + (t.status === "error" ? 1 : 0), fromLinkedin,
    linkedinZeroResults: a.linkedinZeroResults + (t.linkedinTargeted && t.linkedinFound === 0 ? 1 : 0),
  }), { queries: 0, found: 0, added: 0, duplicates: 0, errors: 0, fromLinkedin, linkedinZeroResults: 0 });

  const investigation = await autoInvestigate(deps, startedAt, budget);
  const enrichment = await autoEnrichContacts(deps, startedAt, budget);
  return { terms, totals, ...(await buckets(deps, startedAt)), dismissedNoise, investigation, enrichment, stoppedReason };
}
