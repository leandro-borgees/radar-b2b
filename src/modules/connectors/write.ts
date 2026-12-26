/**
 * Escrita opcional no Google: rascunho no Gmail (nunca envia) e evento na própria agenda.
 * Cada efeito é aprovado por uma pessoa com o conteúdo fixado por hash e roda uma única vez.
 * `db` é service_role: quem chama confere o papel e a operação.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { sha256 } from "@/lib/crypto";
import { flag } from "@/lib/env";
import { ProviderError, json, type Fetch } from "@/modules/ads/http";
import { stable } from "@/modules/agents/approvals";
import { zonedToIso } from "@/modules/crm/util";
import { emergencyReason, guardedFetch } from "@/modules/maintenance/emergency";
import { CALENDAR, GMAIL } from "./google";
import { accessToken, missingTable, type Connector, type Deps } from "./service";

export const writesOn = () => flag("ALLOW_LIVE_GOOGLE_WRITES");
export const NEEDS_0062 = "Aplique a migração 0062 para escrever no Google.";
export const SCOPE_NOTICE = "O Google não tem permissão só para rascunho: gmail.compose também permite enviar. O Radar nunca envia: só cria e edita rascunhos.";

const oneLine = z.string().trim().min(1).max(300).refine((v) => !/[\r\n]/.test(v), "sem quebra de linha");
const email = z.email().max(254);
const local = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "informe data e hora");
const draftSchema = z.strictObject({
  to: z.array(email).min(1).max(10), subject: oneLine, body: z.string().trim().min(1).max(20_000), threadId: z.string().regex(/^[\w-]{1,64}$/).optional(),
});
const eventSchema = z.strictObject({
  summary: oneLine, description: z.string().trim().max(4000).default(""), location: z.string().trim().max(300).default(""),
  start: local, end: local, timeZone: z.string().min(1).max(60),
  attendees: z.array(email).max(20).default([]),
  /** Autorização explícita para convidar terceiros. */
  invite: z.boolean().default(false),
  allowConflict: z.boolean().default(false),
}).refine((e) => e.end > e.start, "o fim precisa ser depois do início")
  .refine((e) => !e.attendees.length || e.invite, "para incluir participantes, autorize o convite");

export type Kind = "gmail_draft" | "calendar_event";
export type DraftPayload = z.infer<typeof draftSchema>;
export type EventPayload = z.infer<typeof eventSchema>;
export type WriteRow = {
  id: string; workspace_id: string; connection_id: string; kind: Kind; action: "create" | "update" | "cancel";
  payload: Record<string, unknown>; payload_hash: string; state: "draft" | "sending" | "uncertain" | "done" | "failed" | "cancelled";
  remote_id: string | null; error: string | null; confirmed_at: string | null; updated_at: string;
};
const PROVIDER = { gmail_draft: "google_gmail_write", calendar_event: "google_calendar_write" } as const;
const hashOf = (kind: Kind, action: string, payload: unknown) => sha256(stable({ kind, action, payload }));

function ok<T>(r: { data: unknown; error: { message: string; code?: string } | null }) {
  if (r.error) throw new Error(missingTable(r.error) ? NEEDS_0062 : r.error.message);
  return r.data as T;
}

function parse(kind: Kind, value: unknown) {
  const r = (kind === "gmail_draft" ? draftSchema : eventSchema).safeParse(value);
  if (!r.success) throw new Error(`Conteúdo inválido: ${r.error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "campo"}: ${i.message}`).join("; ")}`);
  return r.data as Record<string, unknown>;
}

async function connectionFor(db: SupabaseClient, ws: string, kind: Kind) {
  const conn = ok<Connector | null>(await db.from("connections").select("*").eq("workspace_id", ws).eq("provider", PROVIDER[kind]).maybeSingle());
  if (conn?.status !== "connected") throw new Error("Autorize antes a conexão de escrita.");
  return conn;
}

export async function getWrite(db: SupabaseClient, ws: string, id: string) {
  const row = ok<WriteRow | null>(await db.from("google_writes").select("*").eq("workspace_id", ws).eq("id", id).maybeSingle());
  if (!row) throw new Error("Pedido não encontrado.");
  if (!isStuck(row)) return row;
  // A execução morreu no meio: o resultado é incerto. O evento tem id próprio e pode ser repetido.
  const patch = { state: "uncertain" as const, remote_id: row.remote_id ?? (row.kind === "calendar_event" ? eventId(row.id) : null), error: "O envio foi interrompido sem resposta." };
  ok(await db.from("google_writes").update(patch).eq("workspace_id", ws).eq("id", id).eq("state", "sending"));
  return { ...row, ...patch };
}
export const isStuck = (row: Pick<WriteRow, "state" | "updated_at">) => row.state === "sending" && Date.now() - Date.parse(row.updated_at) > 120_000;

/** Prepara um rascunho local. Nada vai ao Google antes da aprovação. */
export async function prepareWrite(db: SupabaseClient, ws: string, userId: string, kind: Kind, value: unknown) {
  const conn = await connectionFor(db, ws, kind);
  const payload = parse(kind, value);
  return ok<{ id: string }>(await db.from("google_writes").insert({
    workspace_id: ws, connection_id: conn.id, kind, payload, payload_hash: hashOf(kind, "create", payload), created_by: userId,
  }).select("id").single()).id;
}

/** Edição ou cancelamento de algo ainda não enviado, ou já criado pelo Radar. Exige nova aprovação. */
export async function proposeChange(db: SupabaseClient, ws: string, id: string, change: { action: "update"; payload: unknown } | { action: "cancel" }) {
  const row = await getWrite(db, ws, id);
  if (row.state === "sending" || row.state === "cancelled") throw new Error("Este pedido não aceita mudança agora.");
  if (row.kind === "gmail_draft" && row.state === "uncertain" && !row.remote_id) throw new Error("Confira antes se o rascunho foi criado.");
  if (change.action === "cancel" && row.kind !== "calendar_event") throw new Error("Rascunho não se cancela pelo Radar: apague no Gmail.");
  // Nada remoto ainda: cancelar é só local, e editar continua sendo criação. Agenda incerta fica com o id gravado.
  const maybeRemote = Boolean(row.remote_id);
  const action = maybeRemote ? change.action : "create";
  const payload = change.action === "update" ? parse(row.kind, change.payload) : row.payload;
  const state = change.action === "cancel" && !maybeRemote ? "cancelled" : "draft";
  const done = ok<unknown[]>(await db.from("google_writes").update({
    action, payload, payload_hash: hashOf(row.kind, action, payload), state, error: null, approved_by: null, approved_at: null, updated_at: new Date().toISOString(),
  }).eq("workspace_id", ws).eq("id", id).eq("state", row.state).eq("payload_hash", row.payload_hash).select("id"));
  if (!done.length) throw new Error("O pedido mudou. Atualize a página.");
}

const EVENTS = `${CALENDAR}/calendars/primary/events`;
const ALLOWED: [string, RegExp][] = [
  ["POST", /^https:\/\/oauth2\.googleapis\.com\/token$/],
  ["GET", new RegExp(`^${GMAIL}/drafts(\\?.*)?$`)],
  ["POST", new RegExp(`^${GMAIL}/drafts$`)],
  ["PUT", new RegExp(`^${GMAIL}/drafts/[\\w-]+$`)],
  ["GET", new RegExp(`^${EVENTS}(/[a-v0-9]+)?(\\?.*)?$`)],
  ["POST", new RegExp(`^${EVENTS}(\\?.*)?$`)],
  ["PATCH", new RegExp(`^${EVENTS}/[a-v0-9]+(\\?.*)?$`)],
  ["DELETE", new RegExp(`^${EVENTS}/[a-v0-9]+(\\?.*)?$`)],
];
/** Só o que está na lista sai: não há caminho de envio de e-mail (drafts/send e messages/send ficam de fora). */
export function writeFetch(db: SupabaseClient, ws: string, f: Fetch): Fetch {
  const guarded = guardedFetch(db, ws, "integrations", f);
  return (async (input: Parameters<Fetch>[0], init?: RequestInit) => {
    const url = String(input), method = init?.method ?? "GET";
    if (!ALLOWED.some(([m, re]) => m === method && re.test(url))) throw new ProviderError("Chamada ao Google não permitida (envio é bloqueado).", 423);
    return guarded(input, init);
  }) as Fetch;
}

const word = (v: string) => `=?UTF-8?B?${Buffer.from(v, "utf8").toString("base64")}?=`;
const messageId = (id: string) => `${id}@radar.invalid`;
export function mime(id: string, p: DraftPayload) {
  return [
    `To: ${p.to.join(", ")}`, `Subject: ${word(p.subject)}`, `Message-ID: <${messageId(id)}>`, "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"', "Content-Transfer-Encoding: base64", "",
    Buffer.from(p.body, "utf8").toString("base64").replace(/.{76}/g, "$&\r\n"),
  ].join("\r\n");
}

type Call = <T>(url: string, method?: string, body?: unknown) => Promise<T>;
type RemoteEvent = { id: string; status?: string; summary?: string; start?: { dateTime?: string }; end?: { dateTime?: string }; transparency?: string };
const eventId = (id: string) => `rd${id.replace(/-/g, "")}`;
const gone = (e: unknown) => e instanceof ProviderError && (e.status === 404 || e.status === 410);
class Refused extends Error {}
/** A chamada saiu, mas o estado remoto não foi confirmado. */
class Unconfirmed extends Error {}

async function draft(call: Call, row: WriteRow) {
  const p = row.payload as DraftPayload;
  const message = { raw: Buffer.from(mime(row.id, p), "utf8").toString("base64url"), ...(p.threadId ? { threadId: p.threadId } : {}) };
  const r = row.action === "update"
    ? await call<{ id?: string }>(`${GMAIL}/drafts/${row.remote_id}`, "PUT", { message })
    : await call<{ id?: string }>(`${GMAIL}/drafts`, "POST", { message });
  if (!r?.id) throw new Unconfirmed("O Gmail não devolveu o identificador do rascunho.");
  return r.id;
}

async function event(call: Call, row: WriteRow) {
  const p = row.payload as EventPayload, id = row.remote_id ?? eventId(row.id), one = `${EVENTS}/${id}`;
  // Em mudança e cancelamento, quem já tinha sido convidado (com autorização) precisa ser avisado, inclusive se saiu.
  const notify = `?sendUpdates=${p.invite || row.action !== "create" ? "all" : "none"}`;
  if (row.action === "cancel") {
    try { await call(`${one}${notify}`, "DELETE"); } catch (e) { if (!gone(e)) throw e; }
    const left = await call<RemoteEvent>(one).catch((e) => { if (gone(e)) return null; throw new Unconfirmed("Cancelamento sem confirmação."); });
    if (left && left.status !== "cancelled") throw new Unconfirmed("O evento continua ativo na agenda.");
    return id;
  }
  const from = zonedToIso(p.start, p.timeZone), to = zonedToIso(p.end, p.timeZone);
  if (!from || !to) throw new Refused("Data inválida.");
  if (!p.allowConflict) {
    const q = new URLSearchParams({ timeMin: from, timeMax: to, singleEvents: "true", maxResults: "20" });
    const busy = (await call<{ items?: RemoteEvent[] }>(`${EVENTS}?${q}`)).items ?? [];
    if (busy.some((e) => e.id !== id && e.status !== "cancelled" && e.transparency !== "transparent")) {
      throw new Refused("Há outro compromisso neste horário. Mude o horário ou marque que aceita o conflito.");
    }
  }
  const body = {
    summary: p.summary, description: p.description, location: p.location, status: "confirmed",
    start: { dateTime: `${p.start}:00`, timeZone: p.timeZone }, end: { dateTime: `${p.end}:00`, timeZone: p.timeZone },
    attendees: p.invite ? p.attendees.map((a) => ({ email: a })) : [], guestsCanInviteOthers: false,
  };
  if (row.action === "create") {
    // Id próprio: repetir não cria outro evento.
    try { await call(`${EVENTS}${notify}`, "POST", { id, ...body }); }
    catch (e) {
      if (!(e instanceof ProviderError && e.status === 409)) throw e;
      await call(`${one}${notify}`, "PATCH", body);
    }
  } else {
    // Alteração de um evento que nunca chegou a existir (envio incerto): cria com o mesmo id.
    try { await call(`${one}${notify}`, "PATCH", body); }
    catch (e) {
      if (!gone(e)) throw e;
      await call(`${EVENTS}${notify}`, "POST", { id, ...body });
    }
  }
  const seen = await call<RemoteEvent>(one).catch(() => null);
  if (!seen || seen.status === "cancelled" || seen.summary !== p.summary
    || Date.parse(seen.start?.dateTime ?? "") !== Date.parse(from)) throw new Unconfirmed("O Google não confirmou o evento como foi aprovado.");
  return id;
}

/**
 * Aprovação do proprietário e execução imediata. `hash` é o do conteúdo que ele viu.
 * Rascunho do Gmail com resultado incerto nunca é recriado sozinho.
 */
export async function approveWrite(db: SupabaseClient, ws: string, userId: string, id: string, hash: string, deps: Deps) {
  if (!writesOn()) throw new Error("Escrita no Google desligada (ALLOW_LIVE_GOOGLE_WRITES).");
  const row = await getWrite(db, ws, id);
  const retriable = row.state === "uncertain" && (row.kind === "calendar_event" || row.action === "update");
  if (row.state !== "draft" && !retriable) throw new Error("Este pedido não está aguardando aprovação.");
  if (row.payload_hash !== hash || hashOf(row.kind, row.action, row.payload) !== hash) throw new Error("O conteúdo mudou. Revise e aprove de novo.");
  const conn = await connectionFor(db, ws, row.kind);
  if (conn.id !== row.connection_id) throw new Error("A conexão autorizada foi trocada. Prepare de novo.");
  const stop = await emergencyReason(db, ws, "integrations");
  if (stop) throw new Error(stop);
  const now = (deps.now ?? new Date()).toISOString();
  // Só quem leva a linha para "sending" chama o Google.
  const claimed = ok<unknown[]>(await db.from("google_writes").update({ state: "sending", approved_by: userId, approved_at: now, error: null, updated_at: now })
    .eq("workspace_id", ws).eq("id", id).eq("state", row.state).eq("payload_hash", hash).select("id"));
  if (!claimed.length) throw new Error("Este pedido já está sendo tratado.");
  const finish = async (patch: Record<string, unknown>) => ok(await db.from("google_writes").update({ ...patch, updated_at: new Date().toISOString() })
    .eq("workspace_id", ws).eq("id", id).eq("state", "sending"));
  let sent = false;
  try {
    const f = writeFetch(db, ws, deps.fetch);
    const token = await accessToken(db, conn, { ...deps, fetch: f });
    const call: Call = <T,>(url: string, method = "GET", body?: unknown) => {
      if (method !== "GET") sent = true;
      return json<T>(f, url, {
        method, headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }, { read: method === "GET" });
    };
    const remote = await (row.kind === "gmail_draft" ? draft(call, row) : event(call, row));
    await finish({ state: row.action === "cancel" ? "cancelled" : "done", remote_id: remote, confirmed_at: new Date().toISOString() });
    return row.action === "cancel" ? "Evento cancelado e confirmado." : row.kind === "gmail_draft" ? "Rascunho salvo no Gmail. Nada foi enviado." : "Evento confirmado na agenda.";
  } catch (e) {
    const message = (e instanceof Error ? e.message : "Falha.").slice(0, 500);
    // Recusa do Google (4xx) não muda nada lá; o resto, depois de uma escrita, é incerto.
    const refused = e instanceof Refused || (e instanceof ProviderError && e.status >= 400 && e.status < 500 && e.status !== 408);
    const uncertain = sent && !refused;
    await finish({
      state: uncertain ? "uncertain" : "failed", error: message,
      // Guardado para que editar ou cancelar depois alcance o que talvez exista lá.
      ...(uncertain && row.kind === "calendar_event" ? { remote_id: row.remote_id ?? eventId(row.id) } : {}),
    });
    throw new Error(sent && !refused ? `Resultado incerto, confira no Google: ${message}` : message);
  }
}

const uncertainCreate = async (db: SupabaseClient, ws: string, id: string) => {
  const row = await getWrite(db, ws, id);
  if (row.kind !== "gmail_draft" || row.action !== "create" || row.state !== "uncertain") throw new Error("Só a criação incerta de um rascunho é conferida.");
  return row;
};

/** Criação incerta: procura pelo Message-ID. Só lê. Não achar não prova que não existe: continua incerto. */
export async function checkDraft(db: SupabaseClient, ws: string, id: string, deps: Deps) {
  const row = await uncertainCreate(db, ws, id);
  const f = writeFetch(db, ws, deps.fetch);
  const token = await accessToken(db, await connectionFor(db, ws, row.kind), { ...deps, fetch: f });
  const q = new URLSearchParams({ q: `rfc822msgid:${messageId(row.id)}`, maxResults: "2" });
  const found = (await json<{ drafts?: { id: string }[] }>(f, `${GMAIL}/drafts?${q}`, { headers: { Authorization: `Bearer ${token}` } }, { read: true })).drafts?.[0];
  if (!found) return "Não encontrado pela busca. Confira os rascunhos no Gmail antes de confirmar que não existe.";
  ok(await db.from("google_writes").update({ state: "done", remote_id: found.id, error: null, confirmed_at: new Date().toISOString() })
    .eq("workspace_id", ws).eq("id", id).eq("state", "uncertain"));
  return "O rascunho existe no Gmail.";
}

/** A pessoa olhou o Gmail e o rascunho não está lá: libera para editar e tentar de novo. */
export async function confirmNotCreated(db: SupabaseClient, ws: string, id: string) {
  await uncertainCreate(db, ws, id);
  ok(await db.from("google_writes").update({ state: "failed", error: "Conferido por uma pessoa: o rascunho não foi criado." })
    .eq("workspace_id", ws).eq("id", id).eq("state", "uncertain"));
  return "Registrado. Edite o pedido para tentar de novo.";
}
