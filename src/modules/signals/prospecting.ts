/**
 * Orquestração autônoma da prospecção sob demanda: roda `runResearch` (já existente) termo a termo
 * sobre a biblioteca das duas frentes, sem aprovação por consulta. Para por orçamento, por cota
 * diária/mensal esgotada, ou por falta de termo elegível. Erro de uma fonte não trava os demais.
 */
import type { FoundItem } from "@/modules/signals/ai-search";
import { dedupeKey } from "@/modules/signals/signal";
import type { ResearchDeps, ResearchResult } from "@/modules/intel/research";
import { runResearch } from "@/modules/intel/research";
import { buildGuidance } from "./commercial-knowledge";
import { LIBRARY, pickTerms, resolveTerm, type Front } from "./prospecting-library";

export type ProspectingOptions = { front?: Front | "all"; budget?: number };
export type TermOutcome = { term: string; status: "done" | "error"; found: number; added: number; duplicates: number; error?: string };
export type ProspectingReport = {
  terms: TermOutcome[];
  totals: { queries: number; found: number; added: number; duplicates: number; errors: number; fromLinkedin: number };
  /** A/B/C só da prospecção comercial privada — licitações públicas têm contagem própria (ver publicPurchase). */
  commercial: { A: number; B: number; C: number };
  /** Licitações não entram no A/B/C comercial: aqui é "quantas" e "quantas com prazo ainda aberto hoje". */
  publicPurchase: { total: number; open: number };
  /** Sinais descartados automaticamente por a "empresa" ser o nome da própria feira, não um prospect real. */
  dismissedNoise: number;
  stoppedReason: "budget" | "quota" | "library_exhausted";
};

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
const COMMERCIAL_NEED_WORDS = [
  "patrocin", "brinde", "material promocional", "parceiro comercial", "ativação de marca",
  "chamada para fornecedor", "apoio institucional", "cota de patrocínio", "permuta",
];
const hasCommercialEvidence = (item: FoundItem) =>
  COMMERCIAL_NEED_WORDS.some((w) => `${item.description} ${item.evidence ?? ""}`.toLowerCase().includes(w));

/**
 * Sites de concorrentes (outras empresas de brindes) aparecendo como se fossem o comprador, só nas
 * consultas de demanda explícita (ex. "procuro fornecedor de brindes" também acha quem OFERECE).
 * Lista curta e explícita, vista na homologação real — nunca um domínio genérico.
 */
const COMPETITOR_DOMAINS = new Set([
  "luminatibrindes.com.br", "cotebrindes.com.br", "iniciativabrindes.com.br",
  "overbrindes.com.br", "brindice.com.br", "brindessp.com.br", "giftcampaign.pt",
]);
const isCompetitorSite = (url: string | null) => {
  try {
    return url != null && COMPETITOR_DOMAINS.has(new URL(url).hostname.replace(/^www\./, ""));
  } catch {
    return false;
  }
};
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
  return items.filter((item) => item.kind === "fair" || (item.kind === "organizer" && !hasCommercialEvidence(item)));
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

export async function runProspecting(deps: ResearchDeps, opts: ProspectingOptions = {}): Promise<ProspectingReport> {
  const budget = opts.budget ?? DEFAULT_BUDGET;
  const startedAt = new Date().toISOString();

  const recent = await recentRequests(deps);
  const byResolved = new Map(LIBRARY.map((t) => [resolveTerm(t, deps.today), t.id] as const));
  const exclude = new Set<string>();
  for (const [resolved, id] of byResolved) if (recent.has(resolved)) exclude.add(id);

  const queue = pickTerms({ front: opts.front ?? "all", budget, exclude });
  const terms: TermOutcome[] = [];
  let stoppedReason: ProspectingReport["stoppedReason"] = queue.length < budget ? "library_exhausted" : "budget";
  let fromLinkedin = 0;
  let dismissedNoise = 0;

  for (const term of queue) {
    const query = resolveTerm(term, deps.today);
    // autoSave: true — o dono autorizou a execução inteira de antemão; não há aprovação por item aqui.
    const result: ResearchResult = await runResearch({ ...deps, autoSave: true, extraGuidance: buildGuidance() }, query);
    if ("error" in result) {
      if (isQuotaError(result.error)) {
        stoppedReason = "quota";
        break;
      }
      terms.push({ term: query, status: "error", found: 0, added: 0, duplicates: 0, error: result.error });
      continue;
    }
    terms.push({ term: query, status: "done", found: result.items.length, added: result.added, duplicates: result.duplicates });
    fromLinkedin += result.items.filter((i) => linkedinHost(i.sourceUrl)).length;
    dismissedNoise += await dismissNoise(deps, detectDirectoryNoise(result.items),
      "Calendário genérico de feira/organizador, sem evidência de necessidade comercial.");
    dismissedNoise += await dismissNoise(deps, detectCompetitorNoise(result.items, term.front),
      "Site de um concorrente (oferece brindes), não uma empresa procurando fornecedor.");
  }

  const totals = terms.reduce((a, t) => ({
    queries: a.queries + 1, found: a.found + t.found, added: a.added + t.added,
    duplicates: a.duplicates + t.duplicates, errors: a.errors + (t.status === "error" ? 1 : 0), fromLinkedin,
  }), { queries: 0, found: 0, added: 0, duplicates: 0, errors: 0, fromLinkedin });

  return { terms, totals, ...(await buckets(deps, startedAt)), dismissedNoise, stoppedReason };
}
