import type { SupabaseClient } from "@supabase/supabase-js";
import { stopSequences } from "@/modules/whatsapp/sequences";
import { chunks, fetchAll } from "@/modules/reports/fetch";
import { isProtected } from "./service";

/** Para ações comerciais sobre uma oportunidade que já existe. */
export async function opportunityBlocked(db: SupabaseClient, ws: string, opportunityId: string) {
  const { data, error } = await db.from("opportunities").select("needs_triage,company_id")
    .eq("workspace_id", ws).eq("id", opportunityId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return true; // usado como trava: na dúvida, bloqueia
  return !!data.needs_triage || (!!data.company_id && await isProtected(db, ws, data.company_id as string));
}

/**
 * Depois de proteger contas: oportunidades em andamento dessas empresas vão para triagem
 * e suas sequências param. Ganhas e perdidas não mudam. Devolve quantas foram marcadas.
 */
export async function sweepProtected(db: SupabaseClient, admin: SupabaseClient, ws: string) {
  const { data: stages, error } = await db.from("funnel_stages").select("id").eq("workspace_id", ws).eq("kind", "open");
  if (error) throw new Error(error.message);
  if (!stages?.length) return 0;
  const open = await fetchAll<{ id: string; company_id: string | null }>((a, b) => db.from("opportunities")
    .select("id,company_id").eq("workspace_id", ws).eq("needs_triage", false)
    .in("stage_id", stages.map((s) => s.id)).order("id").range(a, b));
  const blocked = new Set<string>();
  for (const company of new Set(open.flatMap((o) => o.company_id ?? []))) {
    if (await isProtected(db, ws, company)) blocked.add(company);
  }
  const ids = open.filter((o) => o.company_id && blocked.has(o.company_id)).map((o) => o.id);
  for (const part of chunks(ids)) {
    const r = await db.from("opportunities").update({ needs_triage: true }).eq("workspace_id", ws).in("id", part);
    if (r.error) throw new Error(r.error.message);
  }
  for (const opportunityId of ids) await stopSequences(admin, ws, { opportunityId }, "Carteira protegida");
  return ids.length;
}

/** Frase para o retorno da tela. A proteção já foi salva, então falha aqui não a desfaz. */
export async function sweepNotice(db: SupabaseClient, admin: () => SupabaseClient, ws: string) {
  try {
    const n = await sweepProtected(db, admin(), ws);
    return n ? ` ${n} oportunidade(s) em andamento foram para a triagem do funil.` : "";
  } catch (e) {
    console.error("varredura da carteira protegida", e instanceof Error ? e.message : e);
    return " Atenção: não foi possível revisar as oportunidades em andamento. Salve a conta novamente.";
  }
}
