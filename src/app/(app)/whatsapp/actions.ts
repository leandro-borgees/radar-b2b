"use server";

import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireContext } from "@/lib/auth";
import { encrypt } from "@/lib/crypto";
import { flag } from "@/lib/env";
import { done, fail } from "@/lib/flash";
import { phoneE164 } from "@/lib/format";
import { enqueue } from "@/lib/jobs";
import { COMMERCIAL, type Role } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import { emergencyReason } from "@/modules/maintenance/emergency";
import { warningFor } from "@/modules/quality/preflight";
import { upsertContact } from "@/modules/crm/service";
import { TEMPLATE_COLS, must, type Template } from "@/modules/whatsapp/context";
import { findOrCreateConversation, phoneVariants } from "@/modules/whatsapp/conversations";
import { replayStatuses } from "@/modules/whatsapp/inbound";
import { API_VERSION, MEDIA_LIMITS, checkAssets, getConnection, getToken, graph } from "@/modules/whatsapp/meta";
import { CANCELLED, UNKNOWN, dispatch, placeholderCount, queueMessage, renderTemplate, type Message, type OutMedia } from "@/modules/whatsapp/send";
import { enqueueStep, stopSequences, type AutomationKind } from "@/modules/whatsapp/sequences";
import { zonedToUtc } from "./time";

const MANAGERS: Role[] = ["owner", "commercial_manager"];
const text = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

/** Depois de um envio: falha ao marcar o prazo não pode parecer falha de envio (geraria reenvio). */
async function noteResponse(db: SupabaseClient, ws: string, conversationId: string) {
  try {
    const conv = must(await db.from("conversations").select("contact_id,opportunity_id").eq("workspace_id", ws).eq("id", conversationId).maybeSingle()) as
      { contact_id: string | null; opportunity_id: string | null } | null;
    if (!conv) return;
    const ids = conv.opportunity_id ? [conv.opportunity_id]
      : conv.contact_id
        ? (must(await db.from("opportunities").select("id").eq("workspace_id", ws).eq("contact_id", conv.contact_id)
            .gte("inbound_at", "1970-01-01")) as { id: string }[]).map((o) => o.id)
        : [];
    if (!ids.length) return;
    must(await db.from("opportunities").update({ first_response_at: new Date().toISOString() }).eq("workspace_id", ws).in("id", ids).is("first_response_at", null));
  } catch (e) {
    console.error("primeira resposta", conversationId, e instanceof Error ? e.message : e);
  }
}
const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200);

/** Só devolve a conversa se o usuário a enxerga (RLS) no workspace atual. */
async function conversationContext(f: FormData) {
  const ctx = await requireContext(COMMERCIAL);
  const id = text(f, "conversationId");
  const conversation = must(await ctx.supabase.from("conversations").select("id, contact_id, opportunity_id, phone, assignee_id")
    .eq("workspace_id", ctx.workspace.id).eq("id", id).maybeSingle());
  if (!conversation) fail("/whatsapp", "Conversa não encontrada.");
  return { ...ctx, ws: ctx.workspace.id, conversation: conversation!, path: `/whatsapp/${id}` };
}

async function outcome(path: string, ws: string, m: Message): Promise<never> {
  const warning = await warningFor(adminClient(), ws, "whatsapp", m.id);
  if (m.status === "accepted") return done(path, `Mensagem aceita pela Meta.${warning}`);
  if (m.status === "recorded") return done(path, `Envio simulado: nenhuma mensagem real saiu.${warning}`);
  return fail(path, m.status_detail ?? "A mensagem não foi enviada.");
}

export async function sendReply(f: FormData) {
  const { ws, user, workspace, conversation, path, supabase } = await conversationContext(f);
  const templateId = text(f, "templateId") || undefined;
  const key = `manual:${text(f, "key") || randomUUID()}`;
  let body = text(f, "body");
  let params: string[] = [];

  if (templateId) {
    const template = must(await supabase.from("message_templates").select(TEMPLATE_COLS)
      .eq("workspace_id", ws).eq("id", templateId).maybeSingle()) as Template | null;
    if (!template) fail(path, "Modelo não encontrado.");
    params = text(f, "params").split("\n").map((p) => p.trim()).filter(Boolean);
    const needed = placeholderCount(template!.body);
    if (params.length !== needed) fail(path, `Este modelo pede ${needed} parâmetro(s), um por linha.`);
    body = renderTemplate(template!.body, params);
  }
  const upload = f.get("file");
  const file = upload instanceof File && upload.size > 0 ? upload : null;
  if (!body && !file) fail(path, "Escreva a mensagem ou anexe um arquivo.");
  if (file && templateId) fail(path, "Anexo não pode ser enviado junto com modelo.");
  const limit = file ? MEDIA_LIMITS[file.type] : null;
  if (file && (!limit || file.size > Math.min(limit.max, 4 * 1024 * 1024))) fail(path, "Tipo não aceito ou anexo acima de 4 MB.");

  const when = text(f, "scheduledFor");
  const scheduledFor = when ? zonedToUtc(when, workspace.timezone) : undefined;
  if (scheduledFor && !(scheduledFor.getTime() > Date.now())) fail(path, "Escolha um horário futuro.");
  if (scheduledFor && file) fail(path, "Anexos não podem ser agendados.");

  const admin = adminClient();
  let sent: Message;
  try {
    let media: OutMedia | undefined;
    if (file && limit) {
      const connection = await getConnection(admin, ws);
      const token = flag("ALLOW_LIVE_SEND") && connection?.status === "connected" ? await getToken(admin, connection.id) : null;
      let id = `sim:${randomUUID()}`;
      if (token && connection) {
        const stopped = await emergencyReason(admin, ws, "whatsapp");
        if (stopped) throw new Error(stopped);
        const data = new FormData();
        data.set("messaging_product", "whatsapp");
        data.set("type", file.type);
        data.set("file", file, file.name);
        id = (await graph<{ id: string }>(token, `${connection.external_account_id}/media`, { method: "POST", body: data })).id;
      }
      media = { kind: limit.kind, id, filename: file.name, mime: file.type };
    }
    const queued = await queueMessage(admin, ws, {
      conversationId: conversation.id, body, idempotencyKey: key, file: media, actorId: user.id, scheduledFor,
      spec: { templateId, params },
    });
    if (scheduledFor) {
      await enqueue(admin, { workspaceId: ws, kind: "whatsapp_scheduled_send", payload: { messageId: queued.id }, dedupeKey: `wa:send:${queued.id}`, runAt: scheduledFor });
      sent = queued;
    } else {
      sent = await dispatch(admin, ws, queued.id);
      if (sent.status === "accepted") {
        await replayStatuses(admin, ws, sent.id);
        await noteResponse(admin, ws, conversation.id);
      }
    }
    if (!conversation.assignee_id) {
      must(await supabase.from("conversations").update({ assignee_id: user.id }).eq("workspace_id", ws).eq("id", conversation.id));
    }
  } catch (e) {
    return fail(path, message(e));
  }
  if (scheduledFor) done(path, "Envio agendado. A elegibilidade será conferida de novo na hora.");
  await outcome(path, ws, sent);
}

async function ownMessage(f: FormData) {
  const ctx = await conversationContext(f);
  const id = text(f, "messageId");
  const admin = adminClient();
  const row = must(await admin.from("messages").select("id, status, status_detail")
    .eq("workspace_id", ctx.ws).eq("conversation_id", ctx.conversation.id).eq("id", id).maybeSingle());
  if (!row) fail(ctx.path, "Mensagem não encontrada.");
  return { ...ctx, admin, row: row! };
}

export async function retryMessage(f: FormData) {
  const { admin, ws, row, path, conversation } = await ownMessage(f);
  let sent: Message;
  try {
    sent = await dispatch(admin, ws, row.id);
    if (sent.status === "accepted") {
      await replayStatuses(admin, ws, sent.id);
      // Só respostas escritas por pessoa (chave "manual:") contam para o prazo.
      const own = await admin.from("messages").select("idempotency_key").eq("workspace_id", ws).eq("id", row.id).maybeSingle();
      if (own.data?.idempotency_key?.startsWith("manual:")) await noteResponse(admin, ws, conversation.id);
    }
  } catch (e) {
    return fail(path, message(e));
  }
  await outcome(path, ws, sent);
}

export async function cancelScheduled(f: FormData) {
  const { admin, ws, row, path } = await ownMessage(f);
  const r = must(await admin.from("messages").update({ status: "blocked", status_detail: CANCELLED })
    .eq("workspace_id", ws).eq("id", row.id).eq("status", "queued").like("status_detail", "Agendado%").select("id"));
  if (!r?.length) fail(path, "Este envio não está mais agendado.");
  done(path, "Agendamento cancelado.");
}

export async function markUnsent(f: FormData) {
  const { admin, ws, row, path } = await ownMessage(f);
  must(await admin.from("messages").update({ status: "failed", status_detail: "Conferido: não saiu." })
    .eq("workspace_id", ws).eq("id", row.id).eq("status", "queued").eq("status_detail", UNKNOWN));
  done(path, "Marcada como falha; já pode tentar de novo.");
}

export async function addEntry(f: FormData) {
  const { ws, user, supabase, conversation, path } = await conversationContext(f);
  const direction = text(f, "direction") === "manual_log" ? "manual_log" : "note";
  const body = text(f, "body");
  if (!body) fail(path, "Escreva o texto.");
  const { error } = await supabase.from("messages").insert({
    workspace_id: ws, conversation_id: conversation.id, direction, body, actor_id: user.id,
    status: "recorded", idempotency_key: `${direction}:${text(f, "key") || randomUUID()}`,
  });
  if (error && error.code !== "23505") fail(path, error.message);
  if (direction === "manual_log") await noteResponse(adminClient(), ws, conversation.id);
  done(path, direction === "note" ? "Nota interna salva." : "Contato manual registrado.");
}

export async function updateConversation(f: FormData) {
  const { ws, supabase, conversation, path } = await conversationContext(f);
  const status = text(f, "status");
  const patch: Record<string, unknown> = {};
  if (["open", "needs_human", "closed"].includes(status)) patch.status = status;
  if (f.has("assignee")) {
    const assignee = text(f, "assignee");
    if (assignee) {
      const member = must(await adminClient().from("memberships").select("role").eq("workspace_id", ws)
        .eq("user_id", assignee).is("revoked_at", null).maybeSingle());
      if (!member || !COMMERCIAL.includes(member.role as Role)) fail(path, "Responsável inválido.");
    }
    patch.assignee_id = assignee || null;
  }
  if (f.has("opportunityId")) {
    const opportunityId = text(f, "opportunityId");
    if (opportunityId) {
      const found = must(await supabase.from("opportunities").select("id").eq("workspace_id", ws).eq("id", opportunityId).maybeSingle());
      if (!found) fail(path, "Oportunidade inválida.");
    }
    patch.opportunity_id = opportunityId || null;
  }
  if (!Object.keys(patch).length) fail(path, "Nada para alterar.");
  must(await supabase.from("conversations").update(patch).eq("workspace_id", ws).eq("id", conversation.id));
  if (status === "closed" && conversation.contact_id) {
    await stopSequences(adminClient(), ws, { contactId: conversation.contact_id }, "Conversa fechada");
  }
  done(path, "Conversa atualizada.");
}

export async function setPermission(f: FormData) {
  const { ws, supabase, conversation, path } = await conversationContext(f);
  const permission = text(f, "permission");
  const source = text(f, "source");
  if (!["unknown", "transactional", "marketing", "opted_out"].includes(permission)) fail(path, "Permissão inválida.");
  if (source.length < 5) fail(path, "Informe como o contato autorizou (ou recusou).");
  if (!conversation.contact_id) fail(path, "Conversa sem contato.");
  must(await supabase.from("contacts").update({ whatsapp_permission: permission, permission_source: source, permission_at: new Date().toISOString() })
    .eq("workspace_id", ws).eq("id", conversation.contact_id!));
  if (permission === "opted_out") await stopSequences(adminClient(), ws, { contactId: conversation.contact_id! }, "Descadastrado");
  done(path, "Permissão registrada.");
}

export async function openConversation(f: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const phone = phoneE164(text(f, "phone"));
  if (!phone) fail("/whatsapp", "Telefone inválido.");
  const found = must(await supabase.from("contacts").select("id").eq("workspace_id", workspace.id).in("phone", phoneVariants(phone!)).limit(1));
  const contactId = (found?.[0]?.id as string | undefined)
    ?? (await upsertContact(supabase, workspace.id, { name: text(f, "name") || phone!, phone: phone!, source: "manual" })).id;
  const conversation = await findOrCreateConversation(supabase, workspace.id, { phone: phone!, contactId });
  done(`/whatsapp/${conversation.id}`, "Conversa aberta.");
}

/* ---------- conexão (somente proprietário) ---------- */
const CONN = "/whatsapp/conexao";

export async function saveConnection(f: FormData) {
  const { supabase, workspace } = await requireContext(["owner"]);
  const phoneNumberId = text(f, "phoneNumberId"), wabaId = text(f, "wabaId"), token = text(f, "token");
  if (!/^\d{5,20}$/.test(phoneNumberId) || !/^\d{5,20}$/.test(wabaId) || token.length < 20) fail(CONN, "Preencha os identificadores numéricos e o token.");
  const status = "connected", lastError: string | null = null;
  let name = text(f, "name");
  try {
    const phone = await checkAssets(token, wabaId, phoneNumberId);
    name ||= phone.verified_name ?? phone.display_phone_number ?? phoneNumberId;
  } catch (e) {
    // Sem prova de acesso ao número, nada é gravado.
    fail(CONN, message(e));
  }
  const row = {
    workspace_id: workspace.id, provider: "whatsapp", external_account_id: phoneNumberId, display_name: name || phoneNumberId,
    status, last_error: lastError, last_checked_at: new Date().toISOString(), api_version: API_VERSION,
    permissions: [], config: { waba_id: wabaId },
  };
  const existing = must(await supabase.from("connections").select("id").eq("workspace_id", workspace.id)
    .eq("provider", "whatsapp").eq("external_account_id", phoneNumberId).maybeSingle());
  const saved = existing
    ? await adminClient().from("connections").update(row).eq("workspace_id", workspace.id).eq("id", existing.id).select("id").single()
    : await adminClient().from("connections").insert(row).select("id").single();
  if (saved.error) fail(CONN, saved.error.code === "23505" ? "Este número já está conectado a outra operação." : saved.error.message);
  try {
    must(await adminClient().from("connection_secrets").upsert(
      { connection_id: saved.data!.id, ciphertext: encrypt(token), updated_at: new Date().toISOString() }, { onConflict: "connection_id" }));
  } catch (e) {
    fail(CONN, `Token não salvo: ${message(e)}`);
  }
  done(CONN, "Conexão verificada e salva.");
}

async function ownerConnection() {
  const { supabase, workspace } = await requireContext(["owner"]);
  const admin = adminClient();
  const connection = await getConnection(admin, workspace.id);
  if (!connection) fail(CONN, "Nenhuma conexão.");
  return { supabase, admin, ws: workspace.id, connection: connection! };
}

export async function checkConnection() {
  const { admin, ws, connection } = await ownerConnection();
  const token = await getToken(admin, connection.id);
  if (!token) fail(CONN, "Sem token salvo.");
  let error: string | null = null;
  try {
    await checkAssets(token!, connection.config.waba_id ?? "", connection.external_account_id);
  } catch (e) {
    error = message(e);
  }
  must(await admin.from("connections").update({
    status: error ? "error" : "connected", last_error: error, last_checked_at: new Date().toISOString(), api_version: API_VERSION,
  }).eq("workspace_id", ws).eq("id", connection.id));
  if (error) fail(CONN, error);
  done(CONN, "Conexão saudável.");
}

export async function subscribeWebhook() {
  const { admin, ws, connection } = await ownerConnection();
  const stopped = await emergencyReason(admin, ws, "integrations");
  if (stopped) fail(CONN, stopped);
  const token = await getToken(admin, connection.id);
  if (!token) fail(CONN, "Sem token salvo.");
  try {
    await graph(token!, `${encodeURIComponent(connection.config.waba_id ?? "")}/subscribed_apps`, { method: "POST" });
  } catch (e) {
    fail(CONN, message(e));
  }
  done(CONN, "App inscrito nos webhooks desta conta.");
}

export async function disconnect() {
  const { supabase, admin, ws, connection } = await ownerConnection();
  must(await supabase.from("connections").update({ status: "disabled" }).eq("workspace_id", ws).eq("id", connection.id));
  must(await admin.from("connection_secrets").delete().eq("connection_id", connection.id));
  done(CONN, "Desconectado e token apagado.");
}

/* ---------- modelos e respostas rápidas ---------- */
const TPL = "/whatsapp/modelos";

export async function createTemplate(f: FormData) {
  const { supabase, workspace } = await requireContext(MANAGERS);
  const name = text(f, "name"), body = text(f, "body"), kind = text(f, "kind"), category = text(f, "category");
  if (!name || !body) fail(TPL, "Informe nome e texto.");
  if (kind === "provider_template" && !/^[a-z0-9_]+$/.test(name)) fail(TPL, "Use o mesmo nome da Meta: minúsculas, números e _.");
  const { error } = await supabase.from("message_templates").insert({
    workspace_id: workspace.id, name, body, kind: kind === "provider_template" ? kind : "quick_reply",
    category: category === "marketing" ? category : "utility", language: text(f, "language") || "pt_BR",
  });
  if (error) fail(TPL, error.code === "23505" ? "Já existe um modelo com este nome e idioma." : error.message);
  done(TPL, "Modelo salvo como rascunho.");
}

export async function approveTemplate(f: FormData) {
  const { supabase, workspace } = await requireContext(MANAGERS);
  must(await supabase.from("message_templates").update({ internal_approved_at: text(f, "approve") ? new Date().toISOString() : null })
    .eq("workspace_id", workspace.id).eq("id", text(f, "id")));
  done(TPL, "Aprovação interna atualizada.");
}

export async function syncTemplates() {
  const { supabase, workspace } = await requireContext(MANAGERS);
  const admin = adminClient();
  const connection = await getConnection(admin, workspace.id);
  const token = connection?.status === "connected" ? await getToken(admin, connection.id) : null;
  if (!token || !connection) fail(TPL, "Conecte o WhatsApp para consultar o status na Meta.");
  let count = 0;
  try {
    let path = `${encodeURIComponent(connection!.config.waba_id ?? "")}/message_templates?fields=name,language,status,category&limit=200`;
    const r = await graph<{ data?: { name: string; language: string; status: string; category?: string }[] }>(token!, path);
    path = "";
    for (const t of r.data ?? []) {
      const category = t.category?.toLowerCase();
      const updated = must(await supabase.from("message_templates").update({
        provider_status: t.status, ...(category && ["utility", "marketing", "authentication"].includes(category) ? { category } : {}),
      }).eq("workspace_id", workspace.id).eq("kind", "provider_template").eq("name", t.name).eq("language", t.language).select("id"));
      count += updated?.length ?? 0;
    }
  } catch (e) {
    fail(TPL, message(e));
  }
  done(TPL, `${count} modelo(s) atualizado(s).`);
}

/* ---------- automações e sequências ---------- */
const AUTO = "/whatsapp/automacoes";
const KINDS: AutomationKind[] = ["briefing_ack", "missing_info", "proposal_followup", "reactivation"];

export async function saveAutomation(f: FormData) {
  const { supabase, workspace } = await requireContext(MANAGERS);
  const kind = text(f, "kind") as AutomationKind;
  if (!KINDS.includes(kind)) fail(AUTO, "Tipo inválido.");
  const int = (k: string, min: number, max: number) => Math.min(max, Math.max(min, Math.round(Number(text(f, k))) || min));
  const templateId = text(f, "templateId") || null;
  const enabled = f.get("enabled") === "on";
  const from = int("from", 0, 23), to = int("to", 1, 24);
  if (from >= to) fail(AUTO, "O horário final deve ser maior que o inicial.");
  if (enabled && !templateId) fail(AUTO, "Escolha um modelo para ligar.");
  const row = {
    template_id: templateId, enabled, delay_hours: int("delay", 0, 720), max_steps: int("steps", 1, 3),
    send_from_hour: from, send_to_hour: to,
  };
  const existing = must(await supabase.from("automations").select("id").eq("workspace_id", workspace.id).eq("kind", kind).limit(1))?.[0];
  must(existing
    ? await supabase.from("automations").update(row).eq("workspace_id", workspace.id).eq("id", existing.id)
    : await supabase.from("automations").insert({ ...row, workspace_id: workspace.id, kind }));
  if (existing && enabled) {
    const admin = adminClient();
    const paused = must(await admin.from("sequences").update({ status: "active", stop_reason: null, next_at: new Date().toISOString() })
      .eq("workspace_id", workspace.id).eq("automation_id", existing.id).eq("status", "paused").eq("stop_reason", "Automação pausada")
      .select("id, step")) ?? [];
    for (const s of paused) await enqueueStep(admin, workspace.id, s.id, s.step, new Date());
  }
  done(AUTO, enabled ? "Automação ligada." : "Automação salva e desligada.");
}

export async function setSequence(f: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const id = text(f, "id"), action = text(f, "action");
  const patch = action === "pause" ? { status: "paused", stop_reason: "Pausada pela equipe" }
    : action === "resume" ? { status: "active", stop_reason: null, next_at: new Date().toISOString() }
    : { status: "stopped", stop_reason: "Encerrada pela equipe", next_at: null };
  const rows = must(await supabase.from("sequences").update(patch).eq("workspace_id", workspace.id).eq("id", id)
    .in("status", action === "resume" ? ["paused"] : ["active", "paused"]).select("id, step"));
  if (!rows?.length) fail(AUTO, "Sequência não pode ser alterada.");
  if (action === "resume") await enqueueStep(adminClient(), workspace.id, id, rows![0].step, new Date());
  done(AUTO, "Sequência atualizada.");
}
