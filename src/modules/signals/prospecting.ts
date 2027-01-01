/**
 * Orquestração autônoma da prospecção sob demanda: roda `runResearch` (já existente) termo a termo
 * sobre a biblioteca das duas frentes, sem aprovação por consulta. Para por orçamento, por cota
 * diária/mensal esgotada, ou por falta de termo elegível. Erro de uma fonte não trava os demais.
 */
import type { ResearchDeps, ResearchResult } from "@/modules/intel/research";
import { runResearch } from "@/modules/intel/research";
import { LIBRARY, pickTerms, resolveTerm, type Front } from "./prospecting-library";

export type ProspectingOptions = { front?: Front | "all"; budget?: number };
export type TermOutcome = { term: string; status: "done" | "error"; found: number; added: number; duplicates: number; error?: string };
export type ProspectingReport = {
  terms: TermOutcome[];
  totals: { queries: number; found: number; added: number; duplicates: number; errors: number };
  priorityBuckets: { A: number; B: number; C: number };
  stoppedReason: "budget" | "quota" | "library_exhausted";
};

const DEFAULT_BUDGET = 20;
const RECENT_DAYS = 7;
/**
 * Erros que não são do termo pesquisado, e sim do orçamento/pausa da operação inteira: se um
 * termo bateu nisso, o próximo vai bater igual. Parar a execução, não gastar tentando os outros.
 * Cobre: cota de pesquisas (intel/quota.ts), limite de tokens de IA (intel/web-search.ts) e
 * pausa de emergência (maintenance/emergency.ts).
 */
const isQuotaError = (message: string) =>
  message.includes("Cota") || message.includes("Limite de IA") || message.includes("pausa de emergência");

async function recentRequests(deps: ResearchDeps): Promise<Set<string>> {
  const since = new Date(new Date(`${deps.today}T00:00:00Z`).getTime() - RECENT_DAYS * 86_400_000).toISOString();
  const { data, error } = await deps.db.from("research_runs").select("request").eq("workspace_id", deps.workspaceId).gte("created_at", since);
  if (error) throw new Error(error.message);
  return new Set((data ?? []).map((r: { request: string }) => r.request));
}

async function priorityBuckets(deps: ResearchDeps, startedAt: string): Promise<ProspectingReport["priorityBuckets"]> {
  const { data, error } = await deps.db.from("signals").select("priority").eq("workspace_id", deps.workspaceId).gte("collected_at", startedAt);
  if (error) throw new Error(error.message);
  const buckets = { A: 0, B: 0, C: 0 };
  for (const row of (data ?? []) as { priority: number | null }[]) {
    const p = row.priority ?? 0;
    if (p >= 70) buckets.A++;
    else if (p >= 40) buckets.B++;
    else buckets.C++;
  }
  return buckets;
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

  for (const term of queue) {
    const query = resolveTerm(term, deps.today);
    // autoSave: true — o dono autorizou a execução inteira de antemão; não há aprovação por item aqui.
    const result: ResearchResult = await runResearch({ ...deps, autoSave: true }, query);
    if ("error" in result) {
      if (isQuotaError(result.error)) {
        stoppedReason = "quota";
        break;
      }
      terms.push({ term: query, status: "error", found: 0, added: 0, duplicates: 0, error: result.error });
      continue;
    }
    terms.push({ term: query, status: "done", found: result.items.length, added: result.added, duplicates: result.duplicates });
  }

  const totals = terms.reduce((a, t) => ({
    queries: a.queries + 1, found: a.found + t.found, added: a.added + t.added,
    duplicates: a.duplicates + t.duplicates, errors: a.errors + (t.status === "error" ? 1 : 0),
  }), { queries: 0, found: 0, added: 0, duplicates: 0, errors: 0 });

  return { terms, totals, priorityBuckets: await priorityBuckets(deps, startedAt), stoppedReason };
}
