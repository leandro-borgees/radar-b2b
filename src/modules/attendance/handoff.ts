/** Passagem para uma pessoa: trava a conversa e abre uma tarefa com o motivo, uma por conversa e por dia. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { must } from "@/modules/whatsapp/context";

export async function handOff(db: SupabaseClient, ws: string, o: {
  conversationId: string; opportunityId?: string | null; reason: string; now?: Date;
}) {
  const now = o.now ?? new Date();
  must(await db.from("conversations").update({ status: "needs_human" }).eq("workspace_id", ws).eq("id", o.conversationId));
  const task = await db.from("tasks").insert({
    workspace_id: ws, opportunity_id: o.opportunityId ?? null, due_at: now.toISOString(),
    title: `Assumir a conversa e decidir: ${o.reason}`.slice(0, 200),
    dedupe_key: `handoff:${o.conversationId}:${now.toISOString().slice(0, 10)}`,
  });
  // A trava já está gravada: a tarefa repetida (ou recusada) não desfaz o encaminhamento.
  if (task.error && task.error.code !== "23505") console.error("tarefa de atendimento", task.error.message);
}
