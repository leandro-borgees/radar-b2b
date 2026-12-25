import type { SupabaseClient } from "@supabase/supabase-js";
import { isProtected } from "@/modules/crm/service";
import { appendHistory, classify, companyKey, type CompanyLike, type Kind } from "./rules";

export type Suggestion = { company: CompanyLike; kind: Kind; evidence: string };
const PAGE = 1000;

/** Empresas já na base cujo cadastro indica um tipo de parceiro e que ainda não são parceiras. */
export async function suggestPartners(db: SupabaseClient, workspaceId: string, max = 50): Promise<Suggestion[]> {
  const known = await db.from("partnerships").select("company_id").eq("workspace_id", workspaceId).not("company_id", "is", null).limit(5000);
  if (known.error) throw new Error(known.error.message);
  const taken = new Set((known.data ?? []).map((p) => p.company_id as string));
  const out: Suggestion[] = [];
  for (let from = 0; from < 20 * PAGE && out.length < max; from += PAGE) {
    const { data, error } = await db.from("companies").select("id,name,trade_name,cnae,segment,site_url,city")
      .eq("workspace_id", workspaceId).order("id").range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    for (const company of (data ?? []) as CompanyLike[]) {
      const match = !taken.has(company.id) && classify(company);
      if (match) out.push({ company, ...match });
      if (out.length >= max) break;
    }
    if ((data?.length ?? 0) < PAGE) break;
  }
  return out;
}

/** Cria o prospecto. Potencial, recorrência, condições e comissão ficam para uma pessoa. */
export async function registerSuggestion(db: SupabaseClient, workspaceId: string, s: Suggestion, by: string):
  Promise<"created" | "exists" | "protected"> {
  if (await isProtected(db, workspaceId, s.company.id)) return "protected";
  const { error } = await db.from("partnerships").insert({
    workspace_id: workspaceId, company_id: s.company.id, name: (s.company.trade_name || s.company.name).slice(0, 200), kind: s.kind,
    evidence: s.evidence, evidence_url: /^https?:\/\//i.test(s.company.site_url ?? "") ? s.company.site_url : null,
    dedupe_key: companyKey(s.company.id), history: appendHistory([], by, "Registrado como prospecto a partir da base de empresas."),
  });
  if (!error) return "created";
  if (error.code === "23505") return "exists";
  throw new Error(error.message);
}
