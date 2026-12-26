"use server";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { adminClient } from "@/lib/supabase/admin";
import { clientFromEnv } from "@/modules/connectors/jobs";
import { disconnect, getConnector } from "@/modules/connectors/service";
import { approveWrite, checkDraft, confirmNotCreated, prepareWrite, proposeChange, type Kind } from "@/modules/connectors/write";
import { text } from "@/modules/sales/db";

const PAGE = "/configuracoes/conexoes/google";
type Ctx = Awaited<ReturnType<typeof requireContext>>;

async function run(roles: ("owner" | "commercial_manager")[], work: (ctx: Ctx) => Promise<string>) {
  const ctx = await requireContext(roles);
  let message = "", problem = "";
  try { message = await work(ctx); }
  catch (e) { problem = e instanceof Error ? e.message : "Falha."; }
  if (problem) fail(PAGE, problem);
  done(PAGE, message);
}
const list = (v: string) => v.split(/[,;\s]+/).filter(Boolean);
const deps = () => ({ fetch, client: clientFromEnv() });

function payload(kind: Kind, form: FormData, timeZone: string) {
  if (kind === "gmail_draft") {
    const threadId = text(form, "thread_id");
    return { to: list(text(form, "to")), subject: text(form, "subject"), body: text(form, "body"), ...(threadId ? { threadId } : {}) };
  }
  return {
    summary: text(form, "summary"), description: text(form, "description"), location: text(form, "location"), start: text(form, "start"), end: text(form, "end"),
    timeZone, attendees: list(text(form, "attendees")), invite: form.get("invite") === "on", allowConflict: form.get("allow_conflict") === "on",
  };
}
const kindOf = (form: FormData): Kind => (text(form, "kind") === "calendar_event" ? "calendar_event" : "gmail_draft");

export async function prepare(form: FormData) {
  await run(["owner", "commercial_manager"], async ({ workspace, user }) => {
    const kind = kindOf(form);
    await prepareWrite(adminClient(), workspace.id, user.id, kind, payload(kind, form, workspace.timezone));
    return "Preparado. Nada foi enviado ao Google: falta a aprovação do proprietário.";
  });
}
export async function change(form: FormData) {
  await run(["owner", "commercial_manager"], async ({ workspace }) => {
    const action = text(form, "action") === "cancel" ? "cancel" as const : "update" as const;
    await proposeChange(adminClient(), workspace.id, text(form, "id"),
      action === "cancel" ? { action } : { action, payload: payload(kindOf(form), form, workspace.timezone) });
    return "Alteração registrada: aprove para aplicar.";
  });
}
export async function approve(form: FormData) {
  await run(["owner"], async ({ workspace, user }) => approveWrite(adminClient(), workspace.id, user.id, text(form, "id"), text(form, "hash"), deps()));
}
export async function check(form: FormData) {
  await run(["owner"], async ({ workspace }) => checkDraft(adminClient(), workspace.id, text(form, "id"), deps()));
}
export async function notCreated(form: FormData) {
  await run(["owner"], async ({ workspace }) => confirmNotCreated(adminClient(), workspace.id, text(form, "id")));
}
export async function revokeWrite(form: FormData) {
  await run(["owner"], async ({ workspace }) => {
    const conn = await getConnector(adminClient(), workspace.id, text(form, "connection_id"));
    if (!conn) throw new Error("Conexão não encontrada.");
    return disconnect(adminClient(), conn, fetch);
  });
}
