/**
 * Memória relevante para as telas de atendimento, proposta, diretor, carteira e campanhas, lida na hora de exibir (R3-09).
 * Só para pessoas da operação: nunca entra em prompt, preço, prazo ou mensagem, e não é copiada para
 * outro registro (cópia sobreviveria a correção, exclusão, vencimento e desligamento da memória).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { recall, type Purpose } from "./memory";

export type CompanyContext = { companyId: string; facts: Awaited<ReturnType<typeof recall>> };

/**
 * Por empresa, na ordem pedida, no máximo `companies`. Só o que a finalidade permite, nunca restrito; o papel vem das
 * políticas do banco (cliente do usuário). Falha vira "sem memória": o fluxo segue.
 */
export async function memoryForCompanies(db: SupabaseClient, ws: string, companyIds: (string | null)[], purpose: Purpose,
  today: string, companies = 5): Promise<Map<string, CompanyContext>> {
  const out = new Map<string, CompanyContext>();
  try {
    const wanted = [...new Set(companyIds.flatMap((id) => id ?? []))].slice(0, companies);
    for (const [companyId, facts] of await Promise.all(wanted.map(async (c) => [c, await recall(db, ws, c, purpose, today, { limit: 5 })] as const))) {
      if (facts.length) out.set(companyId, { companyId, facts });
    }
  } catch (e) {
    console.warn("memória indisponível", e instanceof Error ? e.message : e);
    out.clear();
  }
  return out;
}

/** Por oportunidade: a mesma memória, pela empresa de cada uma. */
export async function memoryForOpportunities(db: SupabaseClient, ws: string, opportunityIds: string[], purpose: Purpose,
  today: string, companies = 5): Promise<Map<string, CompanyContext>> {
  const out = new Map<string, CompanyContext>();
  if (!opportunityIds.length) return out;
  try {
    const { data, error } = await db.from("opportunities").select("id,company_id").eq("workspace_id", ws).in("id", opportunityIds);
    if (error) throw new Error(error.message);
    const byId = new Map((data as { id: string; company_id: string | null }[]).map((o) => [o.id, o.company_id]));
    const found = await memoryForCompanies(db, ws, opportunityIds.map((id) => byId.get(id) ?? null), purpose, today, companies);
    for (const id of opportunityIds) {
      const context = found.get(byId.get(id) ?? "");
      if (context) out.set(id, context);
    }
  } catch (e) {
    console.warn("memória indisponível", e instanceof Error ? e.message : e);
  }
  return out;
}
