import type { SupabaseClient } from "@supabase/supabase-js";
import type { ModuleJobs } from "@/lib/jobs";
import { isProtected } from "@/modules/crm/service";
import { chunks, fetchAll } from "@/modules/reports/fetch";
import { CONTACT_COLUMNS, needsEnrichment, unchecked, type Contact } from "./classify";
import { findContact, withLastSeen } from "./find";

export const BATCH_MAX = 20;
/** Depois de uma tentativa, a empresa só volta à fila após este prazo (ou se um contato for reprovado). */
export const RETRY_DAYS = 30;

/** Carrega todos os contatos da operação com a última observação de cada um. */
export async function allContacts(db: SupabaseClient, workspaceId: string) {
  const [contacts, evidence] = await Promise.all([
    fetchAll<Contact>((a, b) => db.from("contacts").select(CONTACT_COLUMNS).eq("workspace_id", workspaceId).order("id").range(a, b) as never),
    fetchAll<{ contact_id: string; observed_at: string; method: string }>((a, b) => db.from("contact_evidence")
      .select("contact_id,observed_at,method").eq("workspace_id", workspaceId).order("id").range(a, b)),
  ]);
  return withLastSeen(contacts, evidence);
}

/**
 * Lote limitado, só por pedido explícito do operador (não há agendamento): empresas com contato nunca
 * verificado ou sem e-mail/telefone aproveitável, ainda não tentadas recentemente e sem busca pendente. Devolve quantas entraram.
 */
export async function queueContactSearch(db: SupabaseClient, workspaceId: string, limit = BATCH_MAX, now = new Date()) {
  const max = Math.max(1, Math.min(BATCH_MAX, Math.floor(limit) || BATCH_MAX));
  const [companies, contacts, pending] = await Promise.all([
    fetchAll<{ id: string; domain: string | null; enriched_at: string | null }>((a, b) =>
      db.from("companies").select("id,domain,enriched_at").eq("workspace_id", workspaceId).order("id").range(a, b)),
    allContacts(db, workspaceId),
    fetchAll<{ payload: { companyId?: string } }>((a, b) => db.from("jobs").select("payload").eq("workspace_id", workspaceId)
      .eq("kind", "contacts.find").in("status", ["pending", "running"]).order("id").range(a, b)),
  ]);
  const byCompany = Map.groupBy(contacts, (c) => c.company_id);
  const busy = new Set(pending.map((j) => j.payload.companyId));
  const since = now.getTime() - RETRY_DAYS * 86_400_000;
  const candidates = companies
    .filter((c) => !busy.has(c.id) && !(c.enriched_at && Date.parse(c.enriched_at) > since) && (unchecked(byCompany.get(c.id) ?? []) || needsEnrichment(byCompany.get(c.id) ?? [], now)))
    // Com domínio conhecido primeiro: é onde a busca tem o que consultar.
    .sort((a, b) => Number(!a.domain) - Number(!b.domain));
  const rows = [];
  for (const c of candidates) {
    if (rows.length >= max) break;
    if (await isProtected(db, workspaceId, c.id)) continue;
    rows.push({ workspace_id: workspaceId, kind: "contacts.find", payload: { companyId: c.id },
      dedupe_key: `contacts:${c.id}:${now.toISOString().slice(0, 16)}` });
  }
  let queued = 0;
  for (const part of chunks(rows)) {
    const { data, error } = await db.from("jobs").upsert(part, { onConflict: "dedupe_key", ignoreDuplicates: true }).select("id");
    if (error) throw new Error(error.message);
    queued += data?.length ?? 0;
  }
  return queued;
}

export const jobs: ModuleJobs = {
  handlers: {
    "contacts.find": async (job, db) => {
      if (!job.workspace_id) throw new Error("Job sem operação.");
      await findContact(db, job.workspace_id, String(job.payload.companyId));
    },
  },
};
