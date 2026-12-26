/**
 * Memória relevante para as telas de atendimento, proposta e diretor, lida na hora de exibir (R3-09).
 * Só para pessoas da operação: nunca entra em prompt, preço, prazo ou mensagem, e não é copiada para
 * outro registro (cópia sobreviveria a correção, exclusão, vencimento e desligamento da memória).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { recall, type Purpose } from "./memory";

export type CompanyContext = { companyId: string; facts: Awaited<ReturnType<typeof recall>> };

/**
 * Por oportunidade, na ordem pedida, limitado a `companies` empresas. O isolamento e o papel vêm do filtro
 * por operação e das políticas do banco (cliente do usuário). Falha vira "sem memória": o fluxo segue.
 */
export async function memoryForOpportunities(db: SupabaseClient, ws: string, opportunityIds: string[], purpose: Purpose,
  today: string, companies = 5): Promise<Map<string, CompanyContext>> {
  const out = new Map<string, CompanyContext>();
  if (!opportunityIds.length) return out;
  try {
    const { data, error } = await db.from("opportunities").select("id,company_id").eq("workspace_id", ws).in("id", opportunityIds);
    if (error) throw new Error(error.message);
    const byId = new Map((data as { id: string; company_id: string | null }[]).map((o) => [o.id, o.company_id]));
    const wanted = [...new Set(opportunityIds.flatMap((id) => byId.get(id) ?? []))].slice(0, companies);
    const facts = new Map(await Promise.all(wanted.map(async (c) => [c, await recall(db, ws, c, purpose, today, { limit: 5 })] as const)));
    for (const id of opportunityIds) {
      const companyId = byId.get(id);
      const found = companyId ? facts.get(companyId) : undefined;
      if (companyId && found?.length) out.set(id, { companyId, facts: found });
    }
  } catch (e) {
    console.warn("memória indisponível", e instanceof Error ? e.message : e);
    out.clear();
  }
  return out;
}
