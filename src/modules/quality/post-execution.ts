/**
 * Conferência depois da execução, só lendo o que ficou gravado: efeito incerto, discrepância e repetição.
 * Não reenvia nem corrige nada. Grava identificadores (nunca texto, nome ou contato) e abre uma tarefa por achado.
 * Exige cliente service_role. Sem a migração 0063 não faz nada.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { sha256 } from "@/lib/crypto";
import { missingTable } from "@/modules/reports/sales";
import { amountsIn } from "./rules";

export const POST_RULES = {
  envio_incerto: ["Mensagem sem confirmação de envio", "hard"],
  envio_repetido: ["Mesma mensagem saiu duas vezes na conversa", "soft"],
  valor_divergente: ["Valor enviado diferente da versão da proposta", "hard"],
  publicacao_incerta: ["Envio por API sem confirmação", "hard"],
  publicacao_divergente: ["Publicação marcada como feita sem confirmação da API", "soft"],
  tarefa_falhou: ["Trabalho em segundo plano falhou", "soft"],
} as const;
export type PostRule = keyof typeof POST_RULES;
export type PostFinding = {
  rule: PostRule; subject_type: "message" | "email" | "delivery" | "publication" | "job" | "task"; subject_id: string; evidence: string;
  agent: string | null; skill_id: string | null; process: string | null;
};

const HOUR = 3600_000, SENT = ["accepted", "sent", "delivered", "read"];
const found = <T>(r: { data: T[] | null; error: { message: string; code?: string } | null }): T[] => {
  if (!r.error) return r.data ?? [];
  // Módulo ainda não instalado: aquela conferência não roda.
  if (missingTable(r.error) || r.error.code === "42703") return [];
  throw new Error(r.error.message);
};
const nobody = { agent: null, skill_id: null, process: null };
/** O começo da chave de idempotência diz o processo ("proposal:<id>", "cadence:..."). */
const processOf = (key: string | null) => /^([a-z_.]{3,40}):/.exec(key ?? "")?.[1] ?? null;

type Message = { id: string; conversation_id: string; body: string | null; status: string; idempotency_key: string | null; actor_id: string | null; created_at: string };

async function messages(db: SupabaseClient, ws: string, now: Date): Promise<PostFinding[]> {
  const rows = found<Message>(await db.from("messages").select("id,conversation_id,body,status,idempotency_key,actor_id,created_at")
    .eq("workspace_id", ws).eq("direction", "out").gte("created_at", new Date(now.getTime() - 48 * HOUR).toISOString())
    .order("created_at").limit(1000));
  const out: PostFinding[] = [], sent = new Set<string>();
  const hit = (rule: PostRule, m: Message, evidence = "") =>
    out.push({ rule, subject_type: "message", subject_id: m.id, evidence, ...nobody, process: processOf(m.idempotency_key) });
  for (const m of rows) {
    if (m.status === "queued" && now.getTime() - new Date(m.created_at).getTime() > HOUR) hit("envio_incerto", m, "na fila há mais de 1 hora");
    if (!SENT.includes(m.status) || !m.body) continue;
    // Só repetição automática: pessoa pode repetir de propósito.
    const key = `${m.conversation_id}:${sha256(m.body)}`;
    if (sent.has(key) && !m.actor_id) hit("envio_repetido", m);
    sent.add(key);
    const version = /^proposal:([0-9a-f-]{36})$/.exec(m.idempotency_key ?? "")?.[1];
    if (!version) continue;
    const quoted = found<{ total_cents: number }>(await db.from("quote_versions").select("total_cents").eq("workspace_id", ws).eq("id", version).limit(1))[0];
    if (quoted && amountsIn(m.body).some((a) => a.cents !== Number(quoted.total_cents))) hit("valor_divergente", m);
  }
  return out;
}

type Email = { id: string; contact_id: string | null; body: string; status: string; result: string | null; context: { delivery?: string } | null; actor_id: string | null; occurred_at: string };

/** E-mail: o envio marca "failed" + "Enviando" antes de chamar o provedor; parado assim, o efeito é desconhecido. */
async function emails(db: SupabaseClient, ws: string, now: Date): Promise<PostFinding[]> {
  const rows = found<Email>(await db.from("outreach_messages").select("id,contact_id,body,status,result,context,actor_id,occurred_at")
    .eq("workspace_id", ws).eq("channel", "email").eq("direction", "out")
    .gte("occurred_at", new Date(now.getTime() - 48 * HOUR).toISOString()).order("occurred_at").limit(1000));
  const out: PostFinding[] = [], sent = new Set<string>();
  const hit = (rule: PostRule, m: Email) => out.push({ rule, subject_type: "email", subject_id: m.id, evidence: "e-mail", ...nobody, process: "email" });
  for (const m of rows) {
    if (m.status === "failed" && (m.context?.delivery === "uncertain" || (m.result === "Enviando" && now.getTime() - new Date(m.occurred_at).getTime() > HOUR))) {
      hit("envio_incerto", m);
    }
    if (m.status !== "sent" && m.status !== "replied") continue;
    const key = `${m.contact_id}:${sha256(m.body)}`;
    if (sent.has(key) && !m.actor_id) hit("envio_repetido", m);
    sent.add(key);
  }
  return out;
}

async function publications(db: SupabaseClient, ws: string): Promise<PostFinding[]> {
  const rows = found<{ id: string; state: string; publication_id: string | null }>(await db.from("social_deliveries")
    .select("id,state,publication_id").eq("workspace_id", ws).in("state", ["uncertain", "failed"]).limit(500));
  const out: PostFinding[] = rows.filter((d) => d.state === "uncertain")
    .map((d) => ({ rule: "publicacao_incerta", subject_type: "delivery", subject_id: d.id, evidence: "", ...nobody, process: "social.publish" }));
  const ids = rows.filter((d) => d.state === "failed" && d.publication_id).map((d) => d.publication_id!);
  if (!ids.length) return out;
  // "Publicada" sem endereço informado por pessoa, com o envio por API registrado como falho.
  const marked = found<{ id: string }>(await db.from("piece_publications").select("id").eq("workspace_id", ws)
    .eq("status", "published").is("published_url", null).in("id", ids));
  return [...out, ...marked.map((p): PostFinding => ({ rule: "publicacao_divergente", subject_type: "publication", subject_id: p.id, evidence: "", ...nobody, process: "social.publish" }))];
}

async function jobs(db: SupabaseClient, ws: string, now: Date): Promise<PostFinding[]> {
  const rows = found<{ id: string; kind: string; payload: { taskId?: unknown } | null }>(await db.from("jobs")
    .select("id,kind,payload").eq("workspace_id", ws).eq("status", "failed")
    .gte("created_at", new Date(now.getTime() - 7 * 24 * HOUR).toISOString()).limit(200));
  const out: PostFinding[] = [];
  for (const job of rows) {
    const task = typeof job.payload?.taskId === "string" ? job.payload.taskId : null;
    const agent = task ? found<{ agent: string }>(await db.from("agent_tasks").select("agent").eq("workspace_id", ws).eq("id", task).limit(1))[0]?.agent : null;
    const run = task ? found<{ skill_id: string }>(await db.from("skill_runs").select("skill_id").eq("workspace_id", ws).eq("task_id", task).limit(1))[0] : null;
    // O texto do erro pode ter dado pessoal: fica só o tipo do trabalho.
    out.push({ rule: "tarefa_falhou", subject_type: "job", subject_id: job.id, evidence: job.kind.slice(0, 60),
      agent: agent ?? null, skill_id: run?.skill_id ?? null, process: job.kind.slice(0, 60) });
  }
  return out;
}

/** O agente que falha encerra o trabalho na fila normalmente: a falha fica na própria tarefa. */
async function tasks(db: SupabaseClient, ws: string, now: Date): Promise<PostFinding[]> {
  const rows = found<{ id: string; agent: string; kind: string }>(await db.from("agent_tasks").select("id,agent,kind")
    .eq("workspace_id", ws).eq("status", "failed").gte("created_at", new Date(now.getTime() - 7 * 24 * HOUR).toISOString()).limit(200));
  const out: PostFinding[] = [];
  for (const t of rows) {
    const run = found<{ skill_id: string }>(await db.from("skill_runs").select("skill_id").eq("workspace_id", ws).eq("task_id", t.id).limit(1))[0];
    out.push({ rule: "tarefa_falhou", subject_type: "task", subject_id: t.id, evidence: t.kind.slice(0, 60),
      agent: t.agent, skill_id: run?.skill_id ?? null, process: t.kind.slice(0, 60) });
  }
  return out;
}

/** Devolve quantos achados novos; null quando a migração 0063 não está aplicada. */
export async function runPostChecks(db: SupabaseClient, ws: string, now = new Date()) {
  const probe = await db.from("post_checks").select("id").eq("workspace_id", ws).limit(1);
  if (probe.error) {
    if (missingTable(probe.error)) return null;
    throw new Error(probe.error.message);
  }
  const all = [...await messages(db, ws, now), ...await emails(db, ws, now), ...await publications(db, ws),
    ...await jobs(db, ws, now), ...await tasks(db, ws, now)];
  let created = 0;
  for (const f of all) {
    const saved = await db.from("post_checks").insert({ workspace_id: ws, severity: POST_RULES[f.rule][1], ...f });
    if (saved.error) {
      // Já registrado, inclusive os marcados como falso positivo: não avisa de novo.
      if (saved.error.code === "23505") continue;
      throw new Error(saved.error.message);
    }
    created++;
    const task = await db.from("tasks").insert({
      workspace_id: ws, kind: "quality_review", title: `Conferir: ${POST_RULES[f.rule][0].toLowerCase()} (Configurações > Qualidade)`,
      dedupe_key: `post:${f.rule}:${f.subject_id}`, due_at: now.toISOString(),
    });
    if (task.error && task.error.code !== "23505") throw new Error(task.error.message);
  }
  return created;
}

/** Decisão da gestão (o papel é conferido por quem chama); `admin` grava. */
export async function reviewPostCheck(admin: SupabaseClient, ws: string, id: string, userId: string, status: "resolved" | "false_positive") {
  const { data, error } = await admin.from("post_checks").update({ status, reviewed_by: userId, reviewed_at: new Date().toISOString() })
    .eq("workspace_id", ws).eq("id", id).eq("status", "open").select("rule,subject_id");
  if (error) throw new Error(error.message);
  const row = (data ?? [])[0] as { rule: string; subject_id: string } | undefined;
  if (!row) return false;
  await admin.from("tasks").update({ done_at: new Date().toISOString() }).eq("workspace_id", ws).eq("dedupe_key", `post:${row.rule}:${row.subject_id}`);
  return true;
}
