/**
 * Ação de retenção vencida vira uma tarefa e, para recompra elegível, uma inscrição na sequência de
 * reativação existente. As chaves são únicas: repetir a execução não duplica tarefa nem envio.
 * Exige cliente admin. O envio continua com o worker do WhatsApp, que revalida permissão na hora.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { isProtected } from "@/modules/crm/service";
import { fetchAll } from "@/modules/reports/fetch";
import { startReactivation } from "@/modules/reactivation/automation";
import { addDays, eligibility } from "@/modules/reactivation/queue";
import { loadOrders } from "@/modules/reactivation/service";
import { checkEligibility } from "@/modules/whatsapp/context";

const MAX_DUE = 50, MAX_ENROLL = 10;
/** Recompra vencida há mais tempo que isso fica só como tarefa. */
const ENROLL_WINDOW = 60;

export type Due = { id: string; company_id: string | null; opportunity_id: string | null; kind: string; due_on: string;
  title: string; dedupe_key: string };

export const taskKey = (actionKey: string) => `retention:${actionKey}`;
/** Normaliza data vinda do banco (texto ISO ou Date). */
const isoDay = (v: string) => new Date(v).toISOString().slice(0, 10);
const check = (e: { message: string } | null) => { if (e) throw new Error(e.message); };

export async function dueActions(db: SupabaseClient, ws: string, today: string): Promise<Due[]> {
  const { data, error } = await db.from("retention_actions").select("id,company_id,opportunity_id,kind,due_on,title,dedupe_key")
    .eq("workspace_id", ws).eq("status", "open").lte("due_on", today).order("due_on", { ascending: false }).limit(MAX_DUE);
  check(error);
  return ((data ?? []) as Due[]).map((a) => ({ ...a, due_on: isoDay(a.due_on) }));
}

export async function createTasks(db: SupabaseClient, ws: string, due: Due[]) {
  let created = 0;
  for (const a of due) {
    const { error } = await db.from("tasks").insert({
      workspace_id: ws, opportunity_id: a.opportunity_id, title: a.title.slice(0, 200), due_at: `${a.due_on}T12:00:00-03:00`,
      kind: "retention", dedupe_key: taskKey(a.dedupe_key),
    });
    if (!error) created++;
    else if (error.code !== "23505") throw new Error(error.message);
  }
  return created;
}

/**
 * Ação concluída, descartada ou bloqueada encerra a tarefa e, sendo recompra, para a reativação da
 * empresa: quem já tratou a ocasião não deve receber outra mensagem automática.
 */
export async function closeTasks(db: SupabaseClient, ws: string) {
  const tasks = await fetchAll<{ id: string; dedupe_key: string }>((a, b) => db.from("tasks").select("id,dedupe_key")
    .eq("workspace_id", ws).eq("kind", "retention").is("done_at", null).order("id").range(a, b));
  let closed = 0;
  for (const t of tasks) {
    const action = await db.from("retention_actions").select("status,kind,company_id").eq("workspace_id", ws)
      .eq("dedupe_key", t.dedupe_key.replace(/^retention:/, "")).maybeSingle();
    check(action.error);
    if (!action.data || action.data.status === "open") continue;
    if (action.data.kind === "repurchase" && action.data.company_id) await stopReactivation(db, ws, action.data.company_id as string);
    check((await db.from("tasks").update({ done_at: new Date().toISOString() }).eq("workspace_id", ws).eq("id", t.id)).error);
    // Pesquisa ainda não enviada deixa de fazer sentido.
    check((await db.from("outreach_messages").update({ status: "discarded" }).eq("workspace_id", ws)
      .eq("idempotency_key", t.dedupe_key).eq("status", "draft")).error);
    closed++;
  }
  return closed;
}

async function stopReactivation(db: SupabaseClient, ws: string, companyId: string) {
  const contacts = await db.from("contacts").select("id").eq("workspace_id", ws).eq("company_id", companyId);
  check(contacts.error);
  for (const c of contacts.data ?? []) {
    const open = await db.from("sequences").select("id,dedupe_key").eq("workspace_id", ws).eq("contact_id", c.id).in("status", ["active", "paused"]);
    check(open.error);
    for (const s of (open.data ?? []).filter((x) => String(x.dedupe_key).startsWith("reactivation:"))) {
      check((await db.from("sequences").update({ status: "stopped", stop_reason: "Ação de retenção encerrada", next_at: null })
        .eq("workspace_id", ws).eq("id", s.id)).error);
    }
  }
}

/** Só recompra: satisfação, avaliação, ocasião e recuperação não têm modelo aprovado de envio. */
export async function enrollDue(db: SupabaseClient, ws: string, due: Due[], today: string) {
  let enrolled = 0;
  for (const a of due) {
    if (enrolled >= MAX_ENROLL) break;
    if (a.kind !== "repurchase" || !a.company_id || a.due_on < addDays(today, -ENROLL_WINDOW)) continue;
    if (await isProtected(db, ws, a.company_id)) continue;
    const orders = await loadOrders(db, ws, a.company_id);
    const last = orders[orders.length - 1];
    // Mesma compra do último pedido importado: a chave é a do botão de Reativação. Compra mais nova: a da ação.
    const bought = a.dedupe_key.slice(-10);
    const key = last && bought <= addDays(isoDay(last.ordered_on), 30) ? last.external_key : a.dedupe_key;
    const contacts = await db.from("contacts").select("id,whatsapp_permission").eq("workspace_id", ws)
      .eq("company_id", a.company_id).order("created_at");
    check(contacts.error);
    const list = contacts.data ?? [];
    const contact = list.find((c) => c.id === last?.contact_id) ?? list.find((c) => c.whatsapp_permission === "marketing");
    if (!contact) continue;
    // Bloqueio passageiro (fora do horário, limite do dia) não impede inscrever: o worker reagenda o envio.
    const found = await checkEligibility(db, ws, {
      contactId: contact.id as string, automated: true, marketing: true,
      template: { id: "", name: "", kind: "provider_template", category: "marketing", language: "pt_BR", body: "",
        internal_approved_at: "ok", provider_status: "APPROVED" },
    });
    const block = found && !found.temporary ? found.reason : null;
    if (!eligibility({ contactId: contact.id as string, permission: contact.whatsapp_permission as string, protected: false, block }).automation) continue;
    const r = await startReactivation(db, ws, contact.id as string, key);
    if (r.started) enrolled++;
  }
  return enrolled;
}
