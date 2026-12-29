import type { SupabaseClient } from "@supabase/supabase-js";
import { cityCode, search, type Deps } from "./receita";
import { registerCompanies } from "./register";

export type Target = { id: string; cnae: string; uf: string; city: string; priority: "A" | "B" | "C"; weight: number; segment: string };

const PRIORITY_SCORE: Record<Target["priority"], number> = { A: 100, B: 60, C: 30 };

export async function discoverDaily(db: SupabaseClient, workspaceId: string, targets: Target[],
  dailyCap = 30, deps: Deps = {}): Promise<{ created: number; errors: string[]; attempted: string[] }> {
  let created = 0;
  const errors: string[] = [];
  const attempted: string[] = [];

  for (const t of targets) {
    if (created >= dailyCap) break;
    attempted.push(t.id);
    try {
      const code = await cityCode(t.uf, t.city, deps);
      const page = await search({ uf: t.uf, cnae: t.cnae, cityCode: code }, deps);
      if (page.job !== undefined) {
        errors.push(`${t.cnae}/${t.uf}/${t.city}: busca não terminou a tempo, tenta de novo no próximo ciclo.`);
        continue;
      }
      const results = await registerCompanies(db, workspaceId, page.companies);
      for (const r of results) {
        if (created >= dailyCap) break;
        if (r.outcome === "duplicate") {
          console.error(JSON.stringify({ level: "warn", module: "prospecting.discover", outcome: "duplicate", cnpj: r.cnpj, name: r.name }));
          continue;
        }
        if (r.outcome !== "created") continue;
        const { error } = await db.from("companies").update({
          prospect_status: "new",
          prospect_score: PRIORITY_SCORE[t.priority] + t.weight,
          prospect_found_at: new Date().toISOString(),
          prospect_segment: t.segment,
        }).eq("workspace_id", workspaceId).eq("id", r.id);
        if (error) { errors.push(`${t.cnae}/${t.uf}/${t.city}: ${error.message}`); continue; }
        created += 1;
      }
    } catch (e) {
      errors.push(`${t.cnae}/${t.uf}/${t.city}: ${e instanceof Error ? e.message : "falha desconhecida"}`);
    }
  }

  return { created, errors, attempted };
}
