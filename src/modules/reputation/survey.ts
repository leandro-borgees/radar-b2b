/**
 * Pesquisa pós-venda: rascunho para pedido entregue, a partir da ação de satisfação da retenção.
 * Nada é enviado aqui. Sem inscrição em cadência, o envio automático nunca o pega: quem aprova é a pessoa que
 * envia em /cadencias, onde descadastro, permissão e fiscal de qualidade são conferidos de novo.
 * `db` é service_role: quem chama confere o papel.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { channelBlock, type Contactable, type Suppression } from "@/modules/cadence/eligibility";
import { fetchAll } from "@/modules/reports/fetch";
import { missingTable } from "@/modules/seasonal/due";
import { taskKey } from "@/modules/retention/followup";
import { addDays } from "@/modules/reactivation/queue";

const must = <T>(r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};
/** Rascunho cuja ação foi encerrada ou bloqueada, ou cujo pedido já tem resposta, não deve mais sair. */
async function discardStale(db: SupabaseClient, ws: string) {
  const drafts = await fetchAll<{ id: string; opportunity_id: string; idempotency_key: string }>((a, b) => db.from("outreach_messages")
    .select("id,opportunity_id,idempotency_key").eq("workspace_id", ws).eq("status", "draft")
    .like("idempotency_key", taskKey("satisfaction:%")).order("id").range(a, b));
  for (const d of drafts) {
    const action = must(await db.from("retention_actions").select("status").eq("workspace_id", ws)
      .eq("dedupe_key", d.idempotency_key.slice(taskKey("").length)).maybeSingle()) as { status: string } | null;
    const answered = await db.from("feedback_items").select("id").eq("workspace_id", ws).eq("opportunity_id", d.opportunity_id).limit(1);
    if (answered.error && !missingTable(answered.error)) throw new Error(answered.error.message);
    if (action?.status === "open" && !answered.data?.length) continue;
    must(await db.from("outreach_messages").update({ status: "discarded" }).eq("workspace_id", ws).eq("id", d.id).eq("status", "draft"));
  }
}

/** Entrega antiga não recebe pesquisa. */
const WINDOW_DAYS = 60;

export async function prepareSurveys(db: SupabaseClient, ws: string, today: string) {
  await discardStale(db, ws);
  const actions = await fetchAll<{ id: string; opportunity_id: string | null; dedupe_key: string }>((a, b) => db.from("retention_actions")
    .select("id,opportunity_id,dedupe_key").eq("workspace_id", ws).eq("kind", "satisfaction").eq("status", "open")
    .lte("due_on", today).gte("due_on", addDays(today, -WINDOW_DAYS)).order("id").range(a, b));
  const result = { prepared: 0, withoutChannel: 0 };
  if (!actions.length) return result;
  const space = must(await db.from("workspaces").select("name").eq("id", ws).single()) as { name: string };
  const suppressions = must(await db.from("suppressions").select("channel,value").eq("workspace_id", ws)) as Suppression[];

  for (const action of actions) {
    const opp = action.opportunity_id;
    if (!opp) continue;
    // Uma pesquisa por pedido do funil, mesmo com várias ordens de produção.
    const before = must(await db.from("outreach_messages").select("id").eq("workspace_id", ws).eq("opportunity_id", opp)
      .like("idempotency_key", taskKey("satisfaction:%")).limit(1)) as unknown[];
    if (before.length) continue;
    const answered = await db.from("feedback_items").select("id").eq("workspace_id", ws).eq("opportunity_id", opp).limit(1);
    if (answered.error && !missingTable(answered.error)) throw new Error(answered.error.message);
    if (answered.data?.length) continue;
    const owner = must(await db.from("opportunities").select("contact_id").eq("workspace_id", ws).eq("id", opp).maybeSingle()) as { contact_id: string | null } | null;
    const contact = owner?.contact_id ? must(await db.from("contacts").select("*").eq("workspace_id", ws).eq("id", owner.contact_id).maybeSingle()) as
      (Contactable & { id: string; name: string | null }) | null : null;
    const channel = contact && (["email", "whatsapp"] as const).find((c) => !channelBlock(c, contact, suppressions, "post_sale"));
    if (!contact || !channel) { result.withoutChannel++; continue; }
    const first = contact.name?.trim().split(/\s+/)[0];
    const { error } = await db.from("outreach_messages").insert({
      workspace_id: ws, opportunity_id: opp, contact_id: contact.id, channel,
      subject: channel === "email" ? "Como foi o seu pedido?" : null,
      body: `Olá${first ? `, ${first}` : ""}! Aqui é da ${space.name}. Sobre o seu pedido entregue: chegou tudo certo? De 1 a 5, como foi a sua experiência? Se algo não saiu como esperado, conte para a gente.`,
      context: { purpose: "post_sale", approach: "Pesquisa pós-venda", evidence: "pedido entregue" },
      idempotency_key: taskKey(action.dedupe_key),
    });
    if (!error) result.prepared++;
    else if (error.code !== "23505") throw new Error(error.message);
  }
  return result;
}
