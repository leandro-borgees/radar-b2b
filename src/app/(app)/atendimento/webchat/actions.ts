"use server";

import { randomUUID } from "node:crypto";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { COMMERCIAL, type Role } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import { rotateWebchatTokens } from "@/modules/attendance/webchat";
import { audit } from "@/modules/crm/server";
import { noteResponse } from "@/modules/attendance/response";
import { emergencyReason } from "@/modules/maintenance/emergency";
import { preflight, warningFor } from "@/modules/quality/preflight";
import { messageReview } from "@/modules/quality/semantic";

const MANAGERS: Role[] = ["owner", "commercial_manager"];
const PATH = "/atendimento/webchat";
const text = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

export async function saveChannels(f: FormData) {
  const { supabase, workspace } = await requireContext(MANAGERS);
  const current = await supabase.from("radar_settings").select("channels").eq("workspace_id", workspace.id).maybeSingle();
  if (current.error) fail(PATH, current.error.message);
  const channels = (current.data?.channels ?? {}) as Record<string, unknown>;
  const { error } = await supabase.from("radar_settings").upsert({
    workspace_id: workspace.id,
    channels: { ...channels, webchat: { enabled: f.get("webchat") === "on", ai: f.get("ai") === "on" }, proposal: { auto_send: f.get("auto_send") === "on", email: f.get("proposal_email") === "on" } },
    updated_at: new Date().toISOString(),
  }, { onConflict: "workspace_id" });
  if (error) fail(PATH, error.message);
  done(PATH, "Configuração salva.");
}

export async function rotateTokens(f: FormData) {
  const ctx = await requireContext(MANAGERS);
  if (text(f, "confirm") !== "TROCAR") fail(PATH, "Digite TROCAR para confirmar.");
  let sessions = 0;
  try {
    sessions = await rotateWebchatTokens(adminClient(), ctx.workspace.id);
  } catch (e) {
    console.error("rotação de tokens do webchat", e instanceof Error ? e.message : e);
    fail(PATH, "A troca não terminou. Repita a operação.");
  }
  await audit(ctx, "webchat_token_rotate", "conversations", null, { sessoes: sessions });
  done(PATH, `Tokens trocados: ${sessions} sessão(ões) encerrada(s) no navegador do visitante.`);
}

/** Assumir, pausar o assistente, devolver ao assistente ou encerrar. */
export async function setControl(f: FormData) {
  const { supabase, workspace, user } = await requireContext(COMMERCIAL);
  const id = text(f, "id");
  const patch = {
    take: { status: "needs_human", assignee_id: user.id }, pause: { status: "needs_human" },
    resume: { status: "open", assignee_id: null }, close: { status: "closed" },
  }[text(f, "action")];
  if (!patch) fail(PATH, "Ação inválida.");
  const { error } = await supabase.from("conversations").update(patch!).eq("workspace_id", workspace.id).eq("id", id).like("phone", "web:%");
  if (error) fail(`${PATH}?id=${id}`, error.message);
  done(`${PATH}?id=${id}`, "Atualizado.");
}

export async function replyWebchat(f: FormData) {
  const { supabase, workspace, user } = await requireContext(COMMERCIAL);
  const id = text(f, "id");
  const back = `${PATH}?id=${id}`;
  const body = text(f, "body").slice(0, 2000);
  const { data: conv } = await supabase.from("conversations").select("id,status,phone,opportunity_id")
    .eq("workspace_id", workspace.id).eq("id", id).maybeSingle();
  if (!conv || !String(conv.phone).startsWith("web:") || conv.status === "closed") fail(PATH, "Conversa indisponível.");
  if (!body) fail(back, "Escreva a resposta.");
  const admin = adminClient();
  // Não há pausa só do chat: vale a pausa de "Tudo".
  const stopped = await emergencyReason(admin, workspace.id, "all");
  if (stopped) fail(back, stopped);
  const key = text(f, "key") || randomUUID();
  const quality = await preflight(admin, workspace.id, {
    channel: "webchat", origin: "human", subjectId: key, to: String(conv!.phone), text: body, opportunityId: conv!.opportunity_id, conversationId: id,
    review: messageReview(workspace.id),
  });
  if (!quality.allowed) fail(back, quality.reason);
  const paused = quality.reviewed ? await emergencyReason(admin, workspace.id, "all") : null;
  if (paused) fail(back, paused);
  // "manual_log" conta como resposta de pessoa e fica fora do limite de envios do WhatsApp.
  const { error } = await supabase.from("messages").insert({
    workspace_id: workspace.id, conversation_id: id, direction: "manual_log", body, actor_id: user.id,
    idempotency_key: `manual:webchat:${key}`,
  });
  if (error && error.code !== "23505") fail(back, error.message);
  await supabase.from("conversations").update({ assignee_id: user.id }).eq("workspace_id", workspace.id).eq("id", id);
  await noteResponse(supabase, workspace.id, id);
  done(back, `Resposta publicada no chat. O visitante vê enquanto a sessão estiver aberta.${await warningFor(admin, workspace.id, "webchat", key)}`);
}
