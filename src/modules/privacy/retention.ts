/**
 * Expurgo por categoria (LGPD). Desligado por padrão: cada categoria só existe com um prazo em meses em
 * radar_settings.channels.privacy.purge. Nada roda sozinho: a prévia (dry-run) vira um pedido de aprovação
 * com a lista exata de registros; o proprietário aprova e só essa lista é tratada, uma única vez.
 * Supressões, auditoria de autorizações/privacidade e vendas ganhas nunca entram.
 * Cópias em backups e provedores externos não são alcançadas. Exige cliente service_role.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { consumeApproval, requestApproval } from "@/modules/agents/approvals";
import { chunks, fetchAll } from "@/modules/reports/fetch";
import { missingTable } from "@/modules/reports/sales";
import { clearDecisionAudit } from "./service";
import { TIME_ACTION, VOID_ACTION } from "@/modules/reports/time";
import { DECLINED } from "@/modules/sales/proposal-public";

export const PURGE_KIND = "privacy.purge";
/** Teto por categoria em cada execução; o restante aparece na prévia seguinte. */
export const PURGE_BATCH = 500;
export const FILES_BUCKET = "private-files";
const GONE = "[expirado]";

export const CATEGORIES = {
  webhooks: "Conteúdo bruto de webhooks (apaga o conteúdo, mantém o identificador contra repetição)",
  agent_logs: "Entradas, resultados e logs de agentes em tarefas encerradas (custos e datas ficam)",
  assistant: "Conversas com o assistente (apagadas)",
  webchat: "Conversas do webchat do site (texto e identificação apagados)",
  drafts: "Rascunhos de reativação e de cadência nunca enviados",
  audit: "Detalhes da auditoria (quem, o quê e quando ficam; autorizações e privacidade não mudam)",
  attachments: "Anexos de oportunidades perdidas (arquivo e registro apagados)",
  decisions: "Nome e comentário de quem decidiu proposta ou arte em negócios perdidos (a decisão e a data ficam)",
  skill_runs: "Entrada, saída e erro registrados nas execuções de Skills (versão, resultado e data ficam)",
  google_writes: "Conteúdo de rascunhos do Gmail e eventos da agenda criados pelo Radar (situação e data ficam; nada é apagado no Google)",
  memory: "Memória comercial das empresas sem atualização no prazo (conta a data da última atualização; registros apagados)",
} as const;
export type Category = keyof typeof CATEGORIES;
export const CATEGORY_KEYS = Object.keys(CATEGORIES) as Category[];
export type Policy = Partial<Record<Category, number>>;
export type PurgeContent = { cutoffs: Partial<Record<Category, string>>; ids: Partial<Record<Category, string[]>> };

export function purgePolicy(channels: unknown): Policy {
  const raw = (channels as { privacy?: { purge?: Record<string, unknown> } } | null)?.privacy?.purge ?? {};
  return Object.fromEntries(CATEGORY_KEYS.flatMap((k) => {
    const n = raw[k];
    return typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 120 ? [[k, n]] : [];
  }));
}

type Row = Record<string, unknown>;
type Res = { data: unknown; error: { message: string } | null };
function ok<T = Row[]>(r: Res): T {
  if (r.error) throw new Error(r.error.message);
  return r.data as T;
}
const filled = (v: unknown) => v !== null && v !== undefined && v !== GONE && JSON.stringify(v) !== "{}" && JSON.stringify(v) !== "[]";

/** Ids ainda com conteúdo anterior ao corte. Usada na prévia e de novo na execução. */
async function candidates(db: SupabaseClient, ws: string, category: Category, before: string): Promise<string[]> {
  const all = <T = Row>(table: string, columns: string, date: string, order = "id") => fetchAll<T>((a, b) =>
    db.from(table).select(columns).eq("workspace_id", ws).lt(date, before).order(order).range(a, b) as never);
  const inIds = async (table: string, columns: string, column: string, values: string[]) => (await Promise.all(
    chunks(values).map((part) => fetchAll<Row>((a, b) => db.from(table).select(columns).eq("workspace_id", ws)
      .in(column, part).order("id").range(a, b) as never)))).flat();
  const ids = (rows: Row[], key = "id") => [...new Set(rows.map((r) => String(r[key])))];
  /** Perdidas e nunca ganhas. */
  const lostOpportunities = async () => {
    const lost = ids(ok(await db.from("funnel_stages").select("id").eq("workspace_id", ws).eq("kind", "lost")));
    return lost.length ? ids((await inIds("opportunities", "id,won_at", "stage_id", lost)).filter((o) => !o.won_at)) : [];
  };

  switch (category) {
    case "webhooks":
      return ids((await all("webhook_events", "id,payload", "received_at")).filter((r) => filled(r.payload)));
    case "agent_logs": {
      const tasks = await all("agent_tasks", "id,status,input,output,summary,error", "created_at");
      const closed = tasks.filter((t) => ["done", "failed", "cancelled", "rejected"].includes(String(t.status)));
      const runs = await inIds("agent_runs", "id,task_id,summary,evidence,actions,error", "task_id", ids(closed));
      const dirty = new Set(runs.filter((r) => filled(r.summary) || filled(r.evidence) || filled(r.actions) || filled(r.error))
        .map((r) => String(r.task_id)));
      return ids(closed.filter((t) => filled(t.input) || filled(t.output) || filled(t.summary) || filled(t.error) || dirty.has(String(t.id))));
    }
    case "skill_runs": {
      // Sem a migração 0029 não há execuções.
      const probe = await db.from("skill_runs").select("id").eq("workspace_id", ws).limit(1);
      if (probe.error && missingTable(probe.error)) return [];
      return ids((await all("skill_runs", "id,input,output,error", "created_at")).filter((r) => filled(r.input) || filled(r.output) || filled(r.error)));
    }
    case "google_writes": {
      // Sem a migração 0062 não há o que expurgar. Envio em andamento ou incerto ainda precisa do conteúdo.
      const probe = await db.from("google_writes").select("id").eq("workspace_id", ws).limit(1);
      if (probe.error && missingTable(probe.error)) return [];
      return ids((await all("google_writes", "id,payload,state", "created_at"))
        .filter((r) => filled(r.payload) && r.state !== "sending" && r.state !== "uncertain"));
    }
    case "assistant":
      return ids(await all("assistant_messages", "id", "created_at"));
    case "webchat": {
      const convs = (await all("conversations", "id,phone,last_inbound_at,referral", "created_at"))
        .filter((c) => String(c.phone).startsWith("web:") && !(c.last_inbound_at && Date.parse(String(c.last_inbound_at)) >= Date.parse(before)));
      const texts = new Set((await inIds("messages", "id,conversation_id,body,media", "conversation_id", ids(convs)))
        .filter((m) => m.body !== null || m.media !== null).map((m) => String(m.conversation_id)));
      return ids(convs.filter((c) => texts.has(String(c.id))
        || Object.keys((c.referral as Row | null) ?? {}).some((k) => k !== "channel" && k !== "expires_at")));
    }
    case "memory": {
      // Sem a migração 0036 não há memória.
      const probe = await db.from("company_memory").select("id").eq("workspace_id", ws).limit(1);
      if (probe.error && missingTable(probe.error)) return [];
      return ids(await all("company_memory", "id", "updated_at"));
    }
    case "drafts": {
      const reactivation = await all("reactivation_drafts", "company_id", "updated_at", "company_id");
      const outreach = (await all("outreach_messages", "id,status", "created_at")).filter((m) => m.status === "draft");
      return [...reactivation.map((r) => `r:${r.company_id}`), ...outreach.map((m) => `o:${m.id}`)];
    }
    case "audit": {
      const keep = ["approve", "reject", "revoke_all", TIME_ACTION, VOID_ACTION];
      return ids((await all("audit_log", "id,action,detail", "created_at"))
        .filter((r) => !keep.includes(String(r.action)) && !String(r.action).startsWith("privacy_") && filled(r.detail)));
    }
    case "decisions": {
      const opps = await lostOpportunities();
      const quotes = opps.length ? ids(await inIds("quotes", "id", "opportunity_id", opps)) : [];
      const versions = quotes.length ? ids(await inIds("quote_versions", "id", "quote_id", quotes)) : [];
      const old = (r: Row) => !!r.decided_at && Date.parse(String(r.decided_at)) < Date.parse(before)
        && !!r.decided_by_name && r.decided_by_name !== GONE;
      const proposals = await inIds("proposal_decisions", "id,decided_by_name,decided_at", "quote_version_id", versions);
      const arts = await inIds("art_versions", "id,decided_by_name,decided_at", "quote_id", quotes);
      return [...proposals.filter(old).map((r) => `p:${r.id}`), ...arts.filter(old).map((r) => `a:${r.id}`)];
    }
    case "attachments": {
      const opps = await lostOpportunities();
      const requests = opps.length ? ids(await inIds("quote_requests", "id", "opportunity_id", opps)) : [];
      const files = [
        ...await inIds("attachments", "id,created_at", "opportunity_id", opps),
        ...await inIds("attachments", "id,created_at", "quote_request_id", requests),
      ];
      return ids(files.filter((f) => Date.parse(String(f.created_at)) < Date.parse(before)));
    }
  }
}

/** Apaga arquivos no storage e depois os registros; se o storage falhar, o registro fica para repetir. */
export async function removeAttachments(db: SupabaseClient, ws: string, ids: string[]) {
  for (const part of chunks(ids)) {
    const rows = ok<{ id: string; storage_path: string }[]>(await db.from("attachments").select("id,storage_path")
      .eq("workspace_id", ws).in("id", part));
    if (!rows.length) continue;
    const removed = await db.storage.from(FILES_BUCKET).remove(rows.map((r) => r.storage_path));
    if (removed.error) throw new Error(removed.error.message);
    ok(await db.from("attachments").delete().eq("workspace_id", ws).in("id", rows.map((r) => r.id)));
  }
}

async function apply(db: SupabaseClient, ws: string, category: Category, ids: string[], now: string, before: string) {
  if (category === "attachments") return removeAttachments(db, ws, ids);
  const update = async (table: string, values: Row, column: string, list: string[]) => {
    for (const part of chunks(list)) ok(await db.from(table).update(values).eq("workspace_id", ws).in(column, part));
  };
  const remove = async (table: string, column: string, list: string[]) => {
    for (const part of chunks(list)) ok(await db.from(table).delete().eq("workspace_id", ws).in(column, part));
  };
  switch (category) {
    case "webhooks":
      await update("webhook_events", { payload: {} }, "id", ids);
      for (const part of chunks(ids)) {
        ok(await db.from("webhook_events").update({ processed_at: now }).eq("workspace_id", ws).in("id", part).is("processed_at", null));
      }
      return;
    case "agent_logs": {
      for (const part of chunks(ids)) {
        const runs = ok<{ id: string }[]>(await db.from("agent_runs").select("id").eq("workspace_id", ws).in("task_id", part));
        await update("tool_calls", { detail: null }, "run_id", runs.map((r) => r.id));
      }
      await update("agent_runs", { summary: null, evidence: [], actions: [], error: null }, "task_id", ids);
      return update("agent_tasks", { input: {}, output: null, summary: null, error: null, review_note: null }, "id", ids);
    }
    case "skill_runs":
      // O banco só aceita apagar os três juntos.
      return update("skill_runs", { input: {}, output: null, error: null }, "id", ids);
    case "google_writes":
      return update("google_writes", { payload: {}, error: null }, "id", ids);
    case "assistant":
      return remove("assistant_messages", "id", ids);
    case "memory":
      // O corte é reaplicado no próprio DELETE: registro atualizado depois da prévia fica.
      for (const part of chunks(ids)) ok(await db.from("company_memory").delete().eq("workspace_id", ws).lt("updated_at", before).in("id", part));
      return;
    case "webchat": {
      await update("messages", { body: null, media: null }, "conversation_id", ids);
      for (const part of chunks(ids)) {
        const convs = ok<{ id: string; referral: Row | null }[]>(await db.from("conversations").select("id,referral").eq("workspace_id", ws).in("id", part));
        for (const c of convs) {
          await update("conversations", { referral: { channel: "webchat", expires_at: c.referral?.expires_at ?? now }, status: "closed" }, "id", [c.id]);
        }
      }
      return;
    }
    case "drafts": {
      const of = (prefix: string) => ids.filter((i) => i.startsWith(prefix)).map((i) => i.slice(2));
      await remove("reactivation_drafts", "company_id", of("r:"));
      return update("outreach_messages", { status: "discarded", body: GONE, subject: null, context: {} }, "id", of("o:"));
    }
    case "audit":
      return update("audit_log", { detail: {} }, "id", ids);
    case "decisions": {
      const of = (prefix: string) => ids.filter((i) => i.startsWith(prefix)).map((i) => i.slice(2));
      const versions: string[] = [];
      for (const part of chunks(of("p:"))) {
        const rows = ok<{ id: string; quote_version_id: string; comment: string | null }[]>(await db.from("proposal_decisions")
          .select("id,quote_version_id,comment").eq("workspace_id", ws).in("id", part));
        for (const r of rows) {
          versions.push(r.quote_version_id);
          // O marcador de recusa decide o estado da proposta.
          await update("proposal_decisions", { decided_by_name: GONE, comment: r.comment?.startsWith(DECLINED) ? DECLINED : null }, "id", [r.id]);
        }
      }
      await update("art_versions", { decided_by_name: GONE, comment: null }, "id", of("a:"));
      await clearDecisionAudit(db, ws, "quote_versions", versions);
      return clearDecisionAudit(db, ws, "art_versions", of("a:"));
    }
  }
}

export function cutoff(months: number, now: Date) {
  const d = new Date(now);
  d.setUTCMonth(d.getUTCMonth() - months);
  return d.toISOString();
}

/** Dry-run: não altera dado nenhum. */
export async function previewPurge(db: SupabaseClient, ws: string, policy: Policy, now = new Date()) {
  const content: PurgeContent = { cutoffs: {}, ids: {} };
  let total = 0;
  for (const category of CATEGORY_KEYS) {
    const months = policy[category];
    if (!months) continue;
    const before = cutoff(months, now);
    const ids = (await candidates(db, ws, category, before)).slice(0, PURGE_BATCH);
    if (!ids.length) continue;
    content.cutoffs[category] = before;
    content.ids[category] = ids;
    total += ids.length;
  }
  return { content, total };
}

const counts = (ids: PurgeContent["ids"]) =>
  Object.fromEntries(CATEGORY_KEYS.flatMap((k) => (ids[k]?.length ? [[k, ids[k]!.length]] : []))) as Partial<Record<Category, number>>;

/** Gera a prévia e o pedido de aprovação (revoga a prévia anterior). Sem candidatos, não cria nada. */
export async function requestPurge(db: SupabaseClient, ws: string, policy: Policy, now = new Date()) {
  const { content, total } = await previewPurge(db, ws, policy, now);
  if (!total) return null;
  const summary = Object.entries(counts(content.ids)).map(([k, n]) => `${k}: ${n}`).join(", ");
  return requestApproval(db, ws, {
    actionKind: PURGE_KIND, subject: ws, title: `Expurgo LGPD (${summary})`, content: content as Record<string, unknown>,
  });
}

/**
 * Executa uma prévia APROVADA, uma única vez. Só trata o que estava na lista e continua elegível.
 * O registro do que foi feito (e de falha parcial) vai para a auditoria; repetir exige nova prévia.
 */
export async function executePurge(db: SupabaseClient, ws: string, approvalId: string, actorId: string, now = new Date()) {
  const row = ok<{ content: PurgeContent; action_kind: string; subject: string } | null>(await db.from("approvals")
    .select("content,action_kind,subject").eq("workspace_id", ws).eq("id", approvalId).maybeSingle());
  if (!row || row.action_kind !== PURGE_KIND || row.subject !== ws) return null;
  if (!await consumeApproval(db, ws, approvalId, { actionKind: PURGE_KIND, subject: ws, content: row.content as Record<string, unknown> })) return null;

  const done: Partial<Record<Category, number>> = {};
  const failed: Category[] = [];
  for (const category of CATEGORY_KEYS) {
    const listed = row.content.ids[category], before = row.content.cutoffs[category];
    if (!listed?.length || !before) continue;
    try {
      const still = new Set(await candidates(db, ws, category, before));
      const ids = listed.filter((i) => still.has(i));
      await apply(db, ws, category, ids, now.toISOString(), before);
      done[category] = ids.length;
    } catch (e) {
      console.error("expurgo", category, e instanceof Error ? e.message : e);
      failed.push(category);
    }
  }
  ok(await db.from("audit_log").insert({
    workspace_id: ws, actor_id: actorId, action: "privacy_purge", entity: "approvals", entity_id: approvalId,
    detail: { tratados: done, falharam: failed, cortes: row.content.cutoffs },
  }));
  return { done, failed };
}
