/**
 * "Tirar dúvida" pelo link da proposta: vira tarefa e histórico da oportunidade para uma pessoa responder.
 * Não decide nada sobre a versão. O texto fica no histórico (apagável pela anonimização), não no título da tarefa.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { sha256 } from "@/lib/crypto";
import { stopEnrollments } from "@/modules/cadence/service";
import { must } from "@/modules/whatsapp/context";
import { stopSequences } from "@/modules/whatsapp/sequences";
import { readLink } from "./proposal-link";

export async function askQuestion(db: SupabaseClient, o: { token: string; name: string; question: string }, now = new Date()):
  Promise<"ok" | "link_invalido" | "limite"> {
  const link = await readLink(db, o.token);
  if (!link || link.revoked_at || new Date(link.expires_at) <= now) return "link_invalido";
  // Limite por link, além do limite por IP: trocar de rede não enche o CRM.
  const allowed = must(await db.rpc("hit_rate_limit",
    { p_bucket: `proposal-question-link:${sha256(o.token)}`, p_max: 5, p_window_seconds: 3600 }));
  if (!allowed) return "limite";
  const ws = link.workspace_id;
  const quote = must(await db.from("quotes").select("number,opportunity_id").eq("workspace_id", ws).eq("id", link.quote_id).single()) as
    { number: number; opportunity_id: string };
  const opportunityId = quote.opportunity_id;
  const opp = must(await db.from("opportunities").select("owner_id").eq("workspace_id", ws).eq("id", opportunityId).single()) as
    { owner_id: string | null };
  const task = await db.from("tasks").insert({
    workspace_id: ws, opportunity_id: opportunityId, assignee_id: opp.owner_id, due_at: now.toISOString(),
    title: `Responder dúvida do cliente: cotação ${quote.number}`,
    // Por dia: a mesma pergunta feita depois vira tarefa nova; o duplo clique não.
    dedupe_key: `proposal-question:${link.quote_id}:${now.toISOString().slice(0, 10)}:${sha256(o.question).slice(0, 32)}`,
  }).select("id").single();
  // Reenvio da mesma pergunta: já está registrada.
  if (task.error?.code === "23505") return "ok";
  if (task.error) throw new Error(task.error.message);
  const activity = await db.from("activities").insert({
    workspace_id: ws, opportunity_id: opportunityId, kind: "proposal",
    body: `Dúvida pelo link da proposta (${o.name}): ${o.question}`,
  });
  if (activity.error) {
    // Sem o texto a tarefa não serve: desfaz para o cliente poder reenviar.
    await db.from("tasks").delete().eq("workspace_id", ws).eq("id", task.data.id);
    throw new Error(activity.error.message);
  }
  // O cliente respondeu: o acompanhamento automático para. A pergunta já está gravada.
  try {
    await stopSequences(db, ws, { opportunityId }, "Cliente enviou dúvida sobre a proposta");
    await stopEnrollments(db, ws, { opportunityId }, "Cliente enviou dúvida sobre a proposta");
  } catch (e) {
    console.error("acompanhamento após dúvida", e instanceof Error ? e.message : e);
  }
  return "ok";
}
