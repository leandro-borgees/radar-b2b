"use server";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { adminClient } from "@/lib/supabase/admin";
import { clientFromEnv } from "@/modules/connectors/jobs";
import { addResource, disconnect, getConnector, linkItem, linkMeeting, removeResource, syncConnector, taskFromItem, testConnector } from "@/modules/connectors/service";
import { text } from "@/modules/sales/db";

const PAGE = "/configuracoes/conexoes/google";

async function run(roles: ("owner" | "commercial_manager")[], form: FormData, work: (ws: string) => Promise<string>) {
  const { workspace } = await requireContext(roles);
  let message = "", problem = "";
  try { message = await work(workspace.id); }
  catch (e) { problem = e instanceof Error ? e.message : "Falha."; }
  if (problem) fail(PAGE, problem);
  done(PAGE, message);
}
async function connector(ws: string, form: FormData) {
  const conn = await getConnector(adminClient(), ws, text(form, "connection_id"));
  if (!conn) throw new Error("Conexão não encontrada.");
  return conn;
}
// Sem credencial no servidor o teste responde "não configurado" em vez de estourar.
const deps = () => ({
  fetch, client: process.env.GOOGLE_OAUTH_CLIENT_ID && process.env.GOOGLE_OAUTH_CLIENT_SECRET ? clientFromEnv() : { clientId: "", clientSecret: "" },
});

export async function selectResource(form: FormData) {
  await run(["owner"], form, async (ws) => {
    await addResource(adminClient(), await connector(ws, form), deps(), text(form, "external_id"), text(form, "search"));
    return "Recurso selecionado.";
  });
}
export async function dropResource(form: FormData) {
  await run(["owner"], form, async (ws) => {
    await removeResource(adminClient(), ws, text(form, "resource_id"));
    return "Recurso removido, junto com o que foi lido dele.";
  });
}
export async function syncNow(form: FormData) {
  await run(["owner", "commercial_manager"], form, async (ws) => {
    const r = await syncConnector(adminClient(), await connector(ws, form), deps());
    if (r.errors.length) throw new Error(`Sincronização parcial. ${r.errors[0]}`);
    return r.resources ? "Sincronizado." : "Nada selecionado para sincronizar.";
  });
}
export async function disconnectConnector(form: FormData) {
  await run(["owner"], form, async (ws) => disconnect(adminClient(), await connector(ws, form), fetch));
}
export async function saveLink(form: FormData) {
  await run(["owner", "commercial_manager"], form, async (ws) => {
    await linkItem(adminClient(), ws, text(form, "item_id"), text(form, "company_id") || null, text(form, "opportunity_id") || null);
    return "Vínculo salvo.";
  });
}
export async function createItemTask(form: FormData) {
  await run(["owner", "commercial_manager"], form, async (ws) => {
    await taskFromItem(adminClient(), ws, text(form, "item_id"));
    return "Tarefa criada.";
  });
}
export async function testNow(form: FormData) {
  await run(["owner", "commercial_manager"], form, async (ws) => {
    const r = await testConnector(adminClient(), await connector(ws, form), deps());
    if (!r.ok) throw new Error(r.message);
    return r.message;
  });
}
export async function saveMeetingLink(form: FormData) {
  await run(["owner", "commercial_manager"], form, async (ws) => {
    await linkMeeting(adminClient(), ws, text(form, "item_id"), text(form, "meeting_id") || null);
    return "Reunião vinculada.";
  });
}
