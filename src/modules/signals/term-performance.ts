/**
 * Aprendizado contínuo das pesquisas (pedido do dono, 03/01/2027): taxa de sucesso por termo da
 * biblioteca — achados, salvos, duplicados e custo — para priorizar o que rende e reduzir o que não
 * rende. research_runs não guarda o id do termo (só o texto resolvido "request"): resolveTerm() com a
 * data da própria execução refaz a ligação, já que {mes}/{ano} variam por mês.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { LIBRARY, resolveTerm, type LibraryTerm } from "./prospecting-library";

export type RunRow = { request: string; found: number; added: number; duplicates: number; cost_micros: number | null; created_at: string };
export type TermStat = {
  id: string; category: string; front: LibraryTerm["front"]; queries: number; found: number; added: number;
  duplicates: number; costMicros: number;
  /** achados salvos / consultas feitas: 0 quando nunca rendeu um sinal novo. */
  yield: number;
};

function matchTermId(request: string, createdAt: string): string | null {
  const day = createdAt.slice(0, 10);
  for (const term of LIBRARY) if (resolveTerm(term, day) === request) return term.id;
  return null;
}

/** Pura: agrega linhas já lidas de research_runs. Sem correspondência, a execução fica fora (termo livre, fora da biblioteca). */
export function aggregateTermPerformance(runs: RunRow[]): TermStat[] {
  const byId = new Map<string, TermStat>();
  for (const run of runs) {
    const id = matchTermId(run.request, run.created_at);
    if (!id) continue;
    const term = LIBRARY.find((t) => t.id === id);
    if (!term) continue;
    const stat = byId.get(id) ?? { id, category: term.category, front: term.front, queries: 0, found: 0, added: 0, duplicates: 0, costMicros: 0, yield: 0 };
    stat.queries += 1;
    stat.found += run.found;
    stat.added += run.added;
    stat.duplicates += run.duplicates;
    stat.costMicros += run.cost_micros ?? 0;
    byId.set(id, stat);
  }
  return [...byId.values()].map((s) => ({ ...s, yield: s.queries ? s.added / s.queries : 0 })).sort((a, b) => b.yield - a.yield);
}

export async function termPerformance(db: SupabaseClient, workspaceId: string, sinceIso: string): Promise<TermStat[]> {
  const { data, error } = await db.from("research_runs").select("request,found,added,duplicates,cost_micros,created_at")
    .eq("workspace_id", workspaceId).eq("status", "done").gte("created_at", sinceIso);
  if (error) throw new Error(error.message);
  return aggregateTermPerformance(data as RunRow[]);
}
