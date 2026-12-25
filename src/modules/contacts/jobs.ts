import type { SupabaseClient } from "@supabase/supabase-js";
import type { ModuleJobs } from "@/lib/jobs";
import { chunks, fetchAll } from "@/modules/reports/fetch";
import { findContact } from "./find";

/** Um trabalho por empresa sem contato; no máximo uma tentativa por mês. Devolve quantas entraram na fila. */
export async function queueContactSearch(db: SupabaseClient, workspaceId: string) {
  const all = await fetchAll<{ id: string; contacts: { id: string }[] }>((a, b) =>
    db.from("companies").select("id,contacts(id)").eq("workspace_id", workspaceId).order("id").range(a, b));
  const month = new Date().toISOString().slice(0, 7);
  const rows = all.filter((c) => !c.contacts.length).map((c) => ({
    workspace_id: workspaceId, kind: "contacts.find", payload: { companyId: c.id }, dedupe_key: `contacts:${c.id}:${month}`,
  }));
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
