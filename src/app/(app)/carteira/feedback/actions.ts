"use server";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { today } from "@/lib/format";
import { adminClient } from "@/lib/supabase/admin";
import * as fb from "@/modules/reputation/service";
import * as google from "@/modules/reputation/google-reviews";
import { loadDelivery, move } from "@/modules/marketing/deliveries";
import { prepareSurveys } from "@/modules/reputation/survey";
import { syncRetention } from "@/modules/retention/service";

// Dado pessoal: só a equipe comercial. A gravação é do servidor, então o papel é conferido aqui.
const ROLES = ["owner", "commercial_manager", "sales"] as const;
const APPROVERS = ["owner", "commercial_manager"] as const;
const LIST = "/carteira/feedback";
const text = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const page = (f: FormData) => `${LIST}/${encodeURIComponent(text(f, "id"))}`;
const authorized = (f: FormData) => {
  if (f.get("authorized") !== "on") fail(LIST, "Confirme que a origem é sua e que há autorização para registrar.");
};

export async function surveyAction() {
  const { workspace } = await requireContext(ROLES);
  const db = adminClient(), day = today(workspace.timezone);
  let r: Awaited<ReturnType<typeof prepareSurveys>> | null = null;
  try {
    const space = await db.from("workspaces").select("commercial_rules").eq("id", workspace.id).single();
    if (space.error) throw new Error(space.error.message);
    await syncRetention(db, workspace.id, { today: day, timezone: workspace.timezone, commercialRules: space.data.commercial_rules });
    r = await prepareSurveys(db, workspace.id, day);
  } catch (e) { console.error(e); }
  if (!r) fail(LIST, "Não foi possível preparar as pesquisas.");
  done(LIST, `${r!.prepared} pesquisa(s) em rascunho: revise e envie em Cadências. ${r!.withoutChannel} sem contato ou canal permitido. Nada foi enviado.`);
}

export async function addAction(form: FormData) {
  const { user, workspace } = await requireContext(ROLES);
  authorized(form);
  const res = await fb.addFeedback(adminClient(), workspace.id, user.id, {
    source: text(form, "source"), received_on: text(form, "received_on"), rating: text(form, "rating"), author: text(form, "author"),
    body: text(form, "body"), email: text(form, "email"), order_id: text(form, "order_id"), product_id: text(form, "product_id"),
  }, "manual", today(workspace.timezone));
  if ("error" in res) fail(LIST, res.error!);
  if ("duplicate" in res) fail(LIST, "Este feedback já estava registrado.");
  done(`${LIST}/${(res as { id: string }).id}`, "Feedback registrado. A classificação é uma inferência: confira.");
}

export async function importAction(form: FormData) {
  const { user, workspace } = await requireContext(ROLES);
  authorized(form);
  const file = form.get("file");
  if (!(file instanceof File) || !file.size || file.size > 500_000) fail(LIST, "Envie um CSV de até 500 KB.");
  const res = await fb.importCsv(adminClient(), workspace.id, user.id, text(form, "source"), await (file as File).text(), today(workspace.timezone));
  if ("error" in res) fail(LIST, res.error!);
  const r = res as { added: number; duplicates: number; errors: string[] };
  const msg = `${r.added} importado(s), ${r.duplicates} já existente(s).`;
  if (r.errors.length) fail(LIST, `${msg} ${r.errors.slice(0, 5).join(" ")}`);
  done(LIST, msg);
}

async function run(form: FormData, roles: readonly ("owner" | "commercial_manager" | "sales")[], ok: string,
  fn: (ws: string, userId: string) => Promise<object>) {
  const { user, workspace } = await requireContext(roles);
  const res = await fn(workspace.id, user.id);
  if ("error" in res) fail(page(form), String(res.error));
  done(page(form), ok);
}

export async function classifyAction(form: FormData) {
  await run(form, ROLES, "Classificação corrigida.", (ws) => fb.reclassify(adminClient(), ws, text(form, "id"),
    { category: text(form, "category"), sentiment: text(form, "sentiment"), urgency: text(form, "urgency") }));
}
export async function taskAction(form: FormData) {
  await run(form, ROLES, "Tarefa aberta com prazo pela urgência.", (ws, user) =>
    fb.openTask(adminClient(), ws, text(form, "id"), form.get("mine") === "on" ? user : null));
}
export async function resolveAction(form: FormData) {
  await run(form, ROLES, "Resolvido.", (ws) => fb.resolve(adminClient(), ws, text(form, "id"), text(form, "note"), text(form, "lesson")));
}
export async function testimonialAction(form: FormData) {
  await run(form, APPROVERS, "Depoimento liberado para o site. Escolha-o no rascunho da página.", (ws, user) =>
    fb.authorizeTestimonial(adminClient(), ws, user, text(form, "id"),
      { quote: text(form, "quote"), name: text(form, "name"), consent: text(form, "consent"), confirmed: form.get("confirmed") === "on" }));
}
export async function revokeTestimonialAction(form: FormData) {
  await run(form, ROLES, "Consentimento revogado: o depoimento saiu do site.", async (ws) =>
    await fb.revokeTestimonials(adminClient(), ws, [text(form, "id")]) ? {} : { error: "Aplique a migração 0057." });
}
export async function removeAction(form: FormData) {
  await run(form, APPROVERS, "Conteúdo apagado.", async (ws) => {
    if (form.get("confirm") !== "on") return { error: "Marque a confirmação." };
    await fb.removeContent(adminClient(), ws, [text(form, "id")]);
    return {};
  });
}
export async function replyAction(form: FormData) {
  await run(form, ROLES, "Rascunho salvo. Nada foi publicado.", (ws, user) =>
    fb.saveReply(adminClient(), ws, user, text(form, "id"), text(form, "body"), text(form, "reply_id") || undefined));
}
export async function approveAction(form: FormData) {
  await run(form, APPROVERS, "Resposta aprovada. Publique na sua conta e registre aqui.", (ws, user) =>
    fb.approveReply(adminClient(), ws, user, text(form, "reply_id")));
}
export async function publishedAction(form: FormData) {
  await run(form, APPROVERS, "Publicação manual registrada.", (ws, user) =>
    fb.markReplyPublished(adminClient(), ws, user, text(form, "reply_id"), text(form, "url")));
}
export async function apiReplyAction(form: FormData) {
  await run(form, APPROVERS, "Envio ao Google autorizado. Só aparece como publicada com a confirmação do Google.", (ws, user) =>
    google.approveReplyForApi(adminClient(), ws, user, text(form, "reply_id")));
}
export async function checkReplyAction(form: FormData) {
  await run(form, APPROVERS, "Estado conferido no Google.", (ws) => google.checkReply(adminClient(), ws, text(form, "delivery_id")));
}
export async function endReplyAction(form: FormData) {
  await run(form, APPROVERS, "Envio encerrado sem publicação.", async (ws) => {
    const db = adminClient(), d = await loadDelivery(db, ws, text(form, "delivery_id"));
    return d?.reply_id && await move(db, d, ["approved", "uncertain"], { state: d.state === "approved" ? "revoked" : "failed" })
      ? {} : { error: "Este envio não pode mais ser encerrado." };
  });
}
