import type { SupabaseClient } from "@supabase/supabase-js";
import type { ModuleJobs } from "@/lib/jobs";
import { createTask } from "@/modules/agents/runtime";
import { isWhatsApp } from "@/modules/whatsapp/conversations";
import { chunks } from "@/modules/reports/fetch";
import { parseProposalPolicy, pendingProposals } from "@/modules/sales/proposal-send";
import { parsePolicy } from "./policy";

/** Só leads recentes: ligar o agente não dispara o processamento do histórico. */
const WINDOW_MS = 3 * 86400_000;
const PER_TICK = 10;

/** Leads recentes que ainda não foram qualificados nem têm tarefa de qualificação. */
export async function pendingLeads(db: SupabaseClient, workspaceId: string, now = new Date()) {
  const leads = await db.from("opportunities").select("id").eq("workspace_id", workspaceId)
    .gte("inbound_at", new Date(now.getTime() - WINDOW_MS).toISOString()).order("inbound_at", { ascending: false }).limit(200);
  if (leads.error) throw new Error(leads.error.message);
  const ids = (leads.data ?? []).map((l) => l.id as string);
  if (!ids.length) return [];
  const skip = new Set<string>();
  for (const part of chunks(ids, 100)) {
    const done = await db.from("lead_qualifications").select("opportunity_id").eq("workspace_id", workspaceId).in("opportunity_id", part);
    if (done.error) throw new Error(done.error.message);
    const tried = await db.from("agent_tasks").select("dedupe_key").eq("workspace_id", workspaceId).in("dedupe_key", part.map((id) => `qualify:${id}`));
    if (tried.error) throw new Error(tried.error.message);
    for (const r of done.data ?? []) skip.add(r.opportunity_id as string);
    for (const r of tried.data ?? []) skip.add(String(r.dedupe_key).slice(8));
  }
  return ids.filter((i) => !skip.has(i)).slice(0, PER_TICK);
}

export async function enqueueNewLeads(db: SupabaseClient, now = new Date()) {
  const on = await db.from("agent_configs").select("workspace_id").eq("agent", "attendance").eq("enabled", true);
  if (on.error) throw new Error(on.error.message);
  const off = await db.from("radar_settings").select("workspace_id").eq("automations_paused", true);
  if (off.error) throw new Error(off.error.message);
  const paused = new Set((off.data ?? []).map((r) => r.workspace_id));
  for (const { workspace_id } of on.data ?? []) {
    if (paused.has(workspace_id)) continue;
    for (const id of await pendingLeads(db, workspace_id, now)) {
      await createTask(db, workspace_id, {
        agent: "attendance", kind: "attendance.qualify", title: "Qualificar lead novo", input: { opportunityId: id }, dedupeKey: `qualify:${id}`,
      });
    }
  }
}

/** Só mensagens da última hora: ligar a política não responde o histórico. */
const REPLY_WINDOW_MS = 3600_000;

/** Uma tarefa por última mensagem recebida; a própria tarefa revalida tudo antes de responder. */
export async function enqueueReplies(db: SupabaseClient, now = new Date()) {
  const on = await db.from("agent_configs").select("workspace_id").eq("agent", "attendance").eq("enabled", true).eq("autonomy", "execute");
  if (on.error) throw new Error(on.error.message);
  for (const { workspace_id } of on.data ?? []) {
    const settings = await db.from("radar_settings").select("channels,automations_paused").eq("workspace_id", workspace_id).maybeSingle();
    if (settings.error) throw new Error(settings.error.message);
    if (settings.data?.automations_paused || !parsePolicy(settings.data?.channels).autoReply) continue;
    const since = new Date(now.getTime() - REPLY_WINDOW_MS).toISOString();
    const convs = await db.from("conversations").select("id,phone").eq("workspace_id", workspace_id).eq("status", "open")
      .gte("last_inbound_at", since).order("last_inbound_at").limit(PER_TICK * 5);
    if (convs.error) throw new Error(convs.error.message);
    for (const c of convs.data ?? []) {
      // O webchat responde na própria requisição; e-mail é respondido por uma pessoa.
      if (!isWhatsApp(c.phone)) continue;
      const last = await db.from("messages").select("id").eq("workspace_id", workspace_id).eq("conversation_id", c.id)
        .eq("direction", "in").gte("created_at", since).order("created_at", { ascending: false }).limit(1);
      if (last.error) throw new Error(last.error.message);
      const id = last.data?.[0]?.id as string | undefined;
      if (!id) continue;
      await createTask(db, workspace_id, {
        agent: "attendance", kind: "attendance.reply", title: "Responder cliente",
        input: { conversationId: c.id, messageId: id }, dedupeKey: `reply:${id}`,
      });
    }
  }
}

/** Uma tentativa por versão e por dia; o envio em si é idempotente por versão. */
export async function enqueueProposals(db: SupabaseClient, now = new Date()) {
  const on = await db.from("agent_configs").select("workspace_id").eq("agent", "attendance").eq("enabled", true).eq("autonomy", "execute");
  if (on.error) throw new Error(on.error.message);
  for (const { workspace_id } of on.data ?? []) {
    const settings = await db.from("radar_settings").select("channels,automations_paused").eq("workspace_id", workspace_id).maybeSingle();
    if (settings.error) throw new Error(settings.error.message);
    if (settings.data?.automations_paused || !parseProposalPolicy(settings.data?.channels).autoSend) continue;
    for (const versionId of await pendingProposals(db, workspace_id, now)) {
      await createTask(db, workspace_id, {
        agent: "attendance", kind: "attendance.proposal", title: "Enviar proposta validada",
        input: { versionId }, dedupeKey: `proposal:${versionId}:${now.toISOString().slice(0, 10)}`,
      });
    }
  }
}

export const jobs: ModuleJobs = {
  handlers: {}, schedule: async (db) => { await enqueueNewLeads(db); await enqueueReplies(db); await enqueueProposals(db); },
};
