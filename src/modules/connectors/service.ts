/**
 * Conexões Google de um workspace: autorização, seleção de recursos, sincronização e desconexão.
 * Exige cliente service_role (`db`); o workspace e o papel são conferidos por quem chama.
 * Tudo o que vem do Google é dado de terceiros: é gravado como texto e nunca é interpretado.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { decrypt, sha256 } from "@/lib/crypto";
import { saveSecret, type Secret } from "@/modules/ads/connections";
import { fetchAll } from "@/modules/reports/fetch";
import { missingColumn } from "@/modules/meetings/confirmed";
import type { Fetch } from "@/modules/ads/http";
import {
  cleanText, isGoogleDoc, isTextDocument, isUnsupportedDocument, readMail, TEXT_LIMITS, type Attachment, type MailPart, type TextStatus,
} from "./content";
import { documentKind, extractText, maxBytes, type Kind } from "./documents";
import { syncReviews } from "@/modules/reputation/google-reviews";
import { BUSINESS_ACCOUNTS, BUSINESS_INFO, CALENDAR, DRIVE, get, GMAIL, ProviderError, refresh, revokeToken, ALL_SERVICES, isWriteService, WRITE_SERVICES, type Client, type Provider } from "./google";

export type Connector = {
  id: string; workspace_id: string; provider: Provider; display_name: string; status: string;
  permissions: string[]; last_checked_at: string | null; last_error: string | null;
};
export type Resource = {
  id: string; connection_id: string; kind: "label" | "folder" | "file" | "calendar" | "location"; external_id: string; name: string;
  cursor: { syncToken?: string; pageToken?: string; timeMin?: string; timeMax?: string; historyId?: string }; last_synced_at: string | null; last_error: string | null;
};
export type Deps = { fetch: Fetch; client: Client; now?: Date };

const PROVIDERS = Object.keys(ALL_SERVICES);
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** Limites por recurso e por execução: o que sobrar entra na próxima. */
export const LIMITS = { gmailListed: 500, gmailPages: 2, gmailNew: 50, historyPages: 10, drivePages: 10, driveTexts: 20, mailFiles: 3, mailBackfill: 5, calendarPages: 10 };

export const missingTable = (e: { code?: string } | null | undefined) => !!e && (e.code === "42P01" || e.code === "PGRST205");
function ok<T>(r: { data: unknown; error: { message: string; code?: string } | null }) {
  if (r.error) throw new Error(r.error.message);
  return r.data as T;
}
export const maskAccount = (email: string) => email.replace(/^(.{1,2})[^@]*(?=@)/, "$1***");

export async function getConnector(db: SupabaseClient, ws: string, id: string): Promise<Connector | null> {
  if (!UUID.test(id)) return null;
  return ok<Connector | null>(await db.from("connections").select("*").eq("workspace_id", ws).eq("id", id)
    .in("provider", PROVIDERS).maybeSingle());
}

/** Uma conexão por serviço e workspace; o identificador não revela a conta a outra operação. */
export async function ensureConnector(db: SupabaseClient, ws: string, service: Provider): Promise<Connector> {
  const find = () => db.from("connections").select("*").eq("workspace_id", ws).eq("provider", service).maybeSingle();
  const found = ok<Connector | null>(await find());
  if (found) return found;
  const made = await db.from("connections").upsert(
    { workspace_id: ws, provider: service, external_account_id: ws, display_name: ALL_SERVICES[service].label },
    { onConflict: "provider,external_account_id", ignoreDuplicates: true });
  if (made.error?.code === "23514") throw new Error(isWriteService(service) ? "Aplique a migração 0062 para permitir escrita no Google." : "Aplique a migração 0060 para conectar o Perfil da Empresa.");
  ok(made);
  return ok<Connector>(await find());
}

type BusinessAccount = { name: string };
async function businessAccounts(token: string, f: Fetch) {
  const out: BusinessAccount[] = [];
  let page = "";
  for (let i = 0; i < 5; i++) {
    const r = await get<{ accounts?: BusinessAccount[]; nextPageToken?: string }>(f, token, `${BUSINESS_ACCOUNTS}/accounts`, { pageSize: "20", pageToken: page });
    out.push(...(r.accounts ?? []));
    if (!(page = r.nextPageToken ?? "")) break;
  }
  return out;
}

async function accountOf(provider: Provider, token: string, f: Fetch) {
  if (provider === "google_business") {
    // A conta pessoal vem primeiro na lista.
    const first = (await businessAccounts(token, f))[0]?.name;
    if (!first) throw new Error("Esta conta Google não tem Perfil da Empresa.");
    return first;
  }
  return provider === "google_gmail" || provider === "google_gmail_write"
    ? (await get<{ emailAddress: string }>(f, token, `${GMAIL}/profile`)).emailAddress
    : provider === "google_drive"
      ? (await get<{ user: { emailAddress: string } }>(f, token, `${DRIVE}/about`, { fields: "user(emailAddress)" })).user.emailAddress
      : (await get<{ id: string }>(f, token, `${CALENDAR}/users/me/calendarList/primary`)).id;
}

export async function finishConnector(db: SupabaseClient, conn: Connector,
  token: { access_token: string; refresh_token?: string; scope?: string }, f: Fetch) {
  const granted = (token.scope ?? "").split(" ").filter(Boolean);
  const missing = ALL_SERVICES[conn.provider].scopes.filter((s) => !granted.includes(s));
  if (missing.length) throw new Error("Permissão não concedida. Refaça a autorização marcando todas as caixas.");
  const account = await accountOf(conn.provider, token.access_token, f);
  // Trocar de conta invalida o que foi selecionado e lido da anterior.
  const fingerprint = sha256(account.toLowerCase());
  if (isWriteService(conn.provider)) {
    const read = ok<{ config: { account?: string } } | null>(await db.from("connections").select("config").eq("workspace_id", conn.workspace_id)
      .eq("provider", WRITE_SERVICES[conn.provider].reads).neq("status", "disabled").maybeSingle());
    if (read?.config?.account && read.config.account !== fingerprint) throw new Error("A conta autorizada para escrita é diferente da conta de leitura.");
  }
  const config = ok<{ config: { account?: string } }>(await db.from("connections").select("config").eq("id", conn.id).single()).config;
  if (config?.account && config.account !== fingerprint) await purge(db, conn);
  await saveSecret(db, conn.id, { refresh_token: token.refresh_token, scope: token.scope });
  ok(await db.from("connections").update({
    status: "connected", display_name: maskAccount(account), permissions: granted, config: { account: fingerprint },
    last_checked_at: new Date().toISOString(), last_error: null,
  }).eq("workspace_id", conn.workspace_id).eq("id", conn.id));
}

/** Listas longas vão em blocos: o filtro viaja na URL do PostgREST. */
const blocks = <T>(list: T[], n = 100) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, (i + 1) * n));
async function selectIn<T>(values: string[], query: (part: string[]) => PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>) {
  const out: T[] = [];
  for (const part of blocks(values)) out.push(...ok<T[]>(await query(part)));
  return out;
}

/**
 * Tarefas que levam o título de um item apagado. A criada pela pessoa (id do item) continua, sem o
 * conteúdo lido; o lembrete automático da agenda sai.
 */
async function dropItemTasks(db: SupabaseClient, ws: string, itemIds: string[]) {
  for (const part of blocks(itemIds)) {
    ok(await db.from("tasks").update({ title: "Responder/tratar: item de conta desconectada ou removida" }).eq("workspace_id", ws).in("id", part));
    ok(await db.from("tasks").delete().eq("workspace_id", ws).in("dedupe_key", part.map(reminderKey)));
  }
}
const reminderKey = (itemId: string) => `calendar:${itemId}`;

async function purge(db: SupabaseClient, conn: Connector) {
  if (isWriteService(conn.provider)) {
    const gone = await db.from("google_writes").delete().eq("workspace_id", conn.workspace_id).eq("connection_id", conn.id);
    if (gone.error && !missingTable(gone.error)) throw new Error(gone.error.message);
    return;
  }
  const items = await fetchAll<{ id: string }>((a, b) => db.from("connector_items").select("id")
    .eq("workspace_id", conn.workspace_id).eq("connection_id", conn.id).order("id").range(a, b));
  await dropItemTasks(db, conn.workspace_id, items.map((i) => i.id));
  // Os itens caem junto (chave estrangeira).
  ok(await db.from("connector_resources").delete().eq("workspace_id", conn.workspace_id).eq("connection_id", conn.id));
}

async function readSecret(db: SupabaseClient, conn: Connector): Promise<Secret | null> {
  const row = ok<{ ciphertext: string } | null>(await db.from("connection_secrets").select("ciphertext").eq("connection_id", conn.id).maybeSingle());
  return row ? JSON.parse(decrypt(row.ciphertext)) as Secret : null;
}

/** Relê situação e token a cada uso: conexão desativada não volta a ser lida. */
export async function accessToken(db: SupabaseClient, conn: Connector, deps: Deps) {
  const current = await getConnector(db, conn.workspace_id, conn.id);
  const secret = current && current.status !== "disabled" ? await readSecret(db, current) : null;
  if (!secret?.refresh_token) throw new Error("Conexão desconectada. Autorize de novo.");
  try {
    return await refresh(deps.fetch, deps.client, secret.refresh_token);
  } catch (e) {
    if (e instanceof ProviderError && (e.status === 400 || e.status === 401)) {
      ok(await db.from("connections").update({ status: "error", last_error: "Autorização expirada ou revogada no Google. Conecte de novo." })
        .eq("workspace_id", conn.workspace_id).eq("id", conn.id).neq("status", "disabled"));
    }
    throw e;
  }
}

export type Available = { external_id: string; name: string; kind: Resource["kind"] };
const FOLDER = "application/vnd.google-apps.folder";

export async function listAvailable(db: SupabaseClient, conn: Connector, deps: Deps, search = ""): Promise<Available[]> {
  if (isWriteService(conn.provider)) throw new Error("Conexão de escrita não lê recursos.");
  const token = await accessToken(db, conn, deps);
  if (conn.provider === "google_business") {
    const out: Available[] = [];
    for (const account of await businessAccounts(token, deps.fetch)) {
      let page = "";
      for (let i = 0; i < 5; i++) {
        const r = await get<{ locations?: { name: string; title?: string }[]; nextPageToken?: string }>(deps.fetch, token,
          `${BUSINESS_INFO}/${account.name}/locations`, { readMask: "name,title", pageSize: "100", pageToken: page });
        out.push(...(r.locations ?? []).map((l) => ({ external_id: `${account.name}/${l.name}`, name: l.title ?? l.name, kind: "location" as const })));
        if (!(page = r.nextPageToken ?? "")) break;
      }
    }
    const term = search.trim().toLowerCase();
    return term ? out.filter((l) => l.name.toLowerCase().includes(term)) : out;
  }
  if (conn.provider === "google_gmail") {
    const r = await get<{ labels?: { id: string; name: string }[] }>(deps.fetch, token, `${GMAIL}/labels`);
    return (r.labels ?? []).filter((l) => !["SPAM", "TRASH", "DRAFT"].includes(l.id))
      .map((l) => ({ external_id: l.id, name: l.name, kind: "label" }));
  }
  if (conn.provider === "google_calendar") {
    const r = await get<{ items?: { id: string; summary?: string }[] }>(deps.fetch, token, `${CALENDAR}/users/me/calendarList`, { maxResults: "100" });
    return (r.items ?? []).map((c) => ({ external_id: c.id, name: c.summary ?? c.id, kind: "calendar" }));
  }
  const term = search.replace(/\\/g, "\\\\").replace(/'/g, "\\'").slice(0, 80);
  const r = await get<{ files?: { id: string; name: string; mimeType: string }[] }>(deps.fetch, token, `${DRIVE}/files`, {
    q: term ? `name contains '${term}' and trashed = false` : "trashed = false",
    orderBy: "folder,modifiedTime desc", pageSize: "50", fields: "files(id,name,mimeType)",
  });
  return (r.files ?? []).map((x) => ({ external_id: x.id, name: x.name, kind: x.mimeType === FOLDER ? "folder" : "file" }));
}

/** Só entra o que o Google confirma na lista da própria conta (nada digitado à mão). */
export async function addResource(db: SupabaseClient, conn: Connector, deps: Deps, externalId: string, search = "") {
  const item = (await listAvailable(db, conn, deps, search)).find((x) => x.external_id === externalId);
  if (!item) throw new Error("Recurso não encontrado nesta conta.");
  ok(await db.from("connector_resources").upsert({ workspace_id: conn.workspace_id, connection_id: conn.id, ...item },
    { onConflict: "connection_id,external_id", ignoreDuplicates: true }));
}

export async function removeResource(db: SupabaseClient, ws: string, id: string) {
  if (!UUID.test(id)) return;
  const resource = ok<{ connection_id: string; kind: string } | null>(
    await db.from("connector_resources").select("connection_id,kind").eq("workspace_id", ws).eq("id", id).maybeSingle());
  if (!resource) return;
  const items = await fetchAll<{ id: string }>((a, b) => db.from("connector_items").select("id")
    .eq("workspace_id", ws).eq("resource_id", id).order("id").range(a, b));
  await dropItemTasks(db, ws, items.map((i) => i.id));
  ok(await db.from("connector_resources").delete().eq("workspace_id", ws).eq("id", id));
  // Mensagem com dois rótulos estava guardada em um só: os outros precisam ler de novo.
  if (resource.kind === "label") {
    ok(await db.from("connector_resources").update({ cursor: {} }).eq("workspace_id", ws).eq("connection_id", resource.connection_id));
  }
}

type Found = { external_id: string; version: string; title: string; occurred_at: string | null; data: Record<string, unknown>; emails: string[] };
const ADDRESS = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/gu;
const addresses = (text: string) => [...new Set((text.match(ADDRESS) ?? []).map((a) => a.toLowerCase()))].slice(0, 30);
const clip = (v: unknown, n = 300) => String(v ?? "").slice(0, n);
const iso = (v: string | number | undefined) => {
  const d = v === undefined ? null : new Date(v);
  return d && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
};

/** Grava sem duplicar. O vínculo com contato só é sugerido na criação e nunca sobrescreve o que a pessoa escolheu. */
async function store(db: SupabaseClient, conn: Connector, resource: Resource, kind: "message" | "file" | "event", items: Found[]) {
  if (!items.length) return 0;
  const ws = conn.workspace_id;
  const known = await selectIn<{ id: string; external_id: string; erased_at: string | null }>(items.map((i) => i.external_id),
    (part) => db.from("connector_items").select("id,external_id,erased_at").eq("workspace_id", ws).eq("connection_id", conn.id).in("external_id", part));
  const byExternal = new Map(known.map((k) => [k.external_id, k]));
  const emails = [...new Set(items.flatMap((i) => i.emails))];
  const contacts = await selectIn<{ id: string; company_id: string | null; email: string }>(emails,
    (part) => db.from("contacts").select("id,company_id,email").eq("workspace_id", ws).in("email", part));
  let created = 0;
  for (const i of items) {
    const row = {
      version: i.version, title: i.title || "(sem título)", occurred_at: i.occurred_at, data: i.data,
      emails: i.emails.join(" "), removed_at: null, synced_at: new Date().toISOString(),
    };
    const found = byExternal.get(i.external_id);
    if (found) {
      if (!found.erased_at) ok(await db.from("connector_items").update(row).eq("workspace_id", ws).eq("id", found.id));
      continue;
    }
    const match = contacts.find((c) => i.emails.includes(c.email.toLowerCase()));
    ok(await db.from("connector_items").upsert({
      workspace_id: ws, connection_id: conn.id, resource_id: resource.id, kind, external_id: i.external_id, ...row,
      contact_id: match?.id ?? null, company_id: match?.company_id ?? null,
    }, { onConflict: "connection_id,external_id", ignoreDuplicates: true }));
    created++;
  }
  return created;
}

async function markRemoved(db: SupabaseClient, ws: string, ids: string[]) {
  for (const part of blocks(ids)) {
    ok(await db.from("connector_items").update({ removed_at: new Date().toISOString(), data: {}, emails: "" }).eq("workspace_id", ws).in("id", part));
  }
}

type Mail = { id: string; threadId: string; labelIds?: string[]; snippet?: string; internalDate?: string; payload?: MailPart };
type KnownMessage = { id: string; external_id: string; resource_id: string; data: { body?: string; attachments?: Attachment[] }; erased_at: string | null; removed_at: string | null };
const DISCARDED = ["TRASH", "SPAM"];

const knownMessages = (db: SupabaseClient, conn: Connector, ids: string[]) => selectIn<KnownMessage>(ids, (part) => db.from("connector_items")
  .select("id,external_id,resource_id,data,erased_at,removed_at").eq("workspace_id", conn.workspace_id).eq("connection_id", conn.id).in("external_id", part));
/** Falta ler: nunca gravada, gravada antes de o corpo ser lido, ou removida que voltou. */
const unread = (k: KnownMessage | undefined) => !k || (!k.erased_at && (k.data.body === undefined || !!k.removed_at));

/** Anexo legível ainda sem texto (mensagem antiga) ou que falhou. */
const filesPending = (k: KnownMessage) => !!k.data.attachments?.some((a) =>
  documentKind(a.mimeType, a.name) && (!a.textStatus || a.textStatus === "pending" || a.textStatus === "error"));

function textFields(bytes: Uint8Array, kind: Kind, max: number): { textStatus: TextStatus; text?: string; textTruncated?: boolean } {
  const raw = extractText(bytes, kind);
  const clean = raw === null ? null : cleanText(raw, max);
  return clean?.text ? { textStatus: "indexed", text: clean.text, textTruncated: clean.truncated } : { textStatus: "unreadable" };
}

/** Texto dos anexos legíveis. Falha em um anexo não impede a mensagem. */
async function readFiles(token: string, deps: Deps, messageId: string, attachments: Attachment[], files: NonNullable<MailPart["body"]>[]) {
  let count = 0, budget = TEXT_LIMITS.messageAttachments;
  for (const [i, a] of attachments.entries()) {
    const kind = documentKind(a.mimeType, a.name);
    if (!kind) { a.textStatus = "unsupported"; continue; }
    if (a.size > maxBytes(kind)) { a.textStatus = "too_big"; continue; }
    if (count >= LIMITS.mailFiles || budget <= 0) { a.textStatus = "over_limit"; continue; }
    count++;
    try {
      const file = files[i];
      const data = file.data ?? (file.attachmentId ? (await get<{ data?: string }>(deps.fetch, token,
        `${GMAIL}/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(file.attachmentId)}`)).data : undefined);
      if (data === undefined) throw new Error("Anexo sem conteúdo.");
      Object.assign(a, textFields(Buffer.from(data, "base64url"), kind, Math.min(TEXT_LIMITS.attachment, budget)));
      budget -= a.text?.length ?? 0;
    } catch (e) {
      console.error("anexo", messageId, e instanceof Error ? e.message : e);
      a.textStatus = "error";
    }
  }
  return attachments;
}

/**
 * Lê uma mensagem e acerta o que está gravado: grava, move para outro rótulo selecionado ou marca como removida.
 * `labels` liga cada rótulo selecionado ao seu recurso.
 */
async function applyMessage(db: SupabaseClient, conn: Connector, r: Resource, token: string, deps: Deps,
  id: string, known: KnownMessage | undefined, labels: Map<string, string>, reread = false) {
  // Anonimizada: nem se busca de novo.
  if (known?.erased_at) return;
  let m: Mail | null = null;
  try {
    m = await get<Mail>(deps.fetch, token, `${GMAIL}/messages/${encodeURIComponent(id)}?format=full`);
  } catch (e) {
    if (!(e instanceof ProviderError && e.status === 404)) throw e;
  }
  const current = m?.labelIds ?? [r.external_id];
  const kept = m && !current.some((l) => DISCARDED.includes(l)) ? current.filter((l) => labels.has(l)) : [];
  if (!m || !kept.length) {
    if (known && !known.removed_at) await markRemoved(db, conn.workspace_id, [known.id]);
    return;
  }
  if (unread(known) || reread) {
    const header = (name: string) => cleanText(m.payload?.headers?.find((h) => h.name.toLowerCase() === name)?.value ?? "", 500).text;
    const { files, ...mail } = readMail(m.payload);
    await readFiles(token, deps, id, mail.attachments, files);
    await store(db, conn, r, "message", [{
      external_id: id, version: id, title: header("subject"), occurred_at: iso(Number(m.internalDate) || undefined),
      data: { threadId: m.threadId, from: header("from"), to: header("to"), snippet: cleanText(m.snippet ?? "", 300).text, ...mail },
      emails: addresses(`${header("from")} ${header("to")} ${header("cc")}`),
    }]);
  } else if (known && ![...labels].some(([label, resource]) => resource === known.resource_id && kept.includes(label))) {
    ok(await db.from("connector_items").update({ resource_id: labels.get(kept[0]) }).eq("workspace_id", conn.workspace_id).eq("id", known.id));
  }
}

type HistoryMessage = { message: { id: string; labelIds?: string[] }; labelIds?: string[] };
type History = { messagesAdded?: HistoryMessage[]; messagesDeleted?: HistoryMessage[]; labelsAdded?: HistoryMessage[]; labelsRemoved?: HistoryMessage[] };

/** Só o que mudou desde o cursor. `false` = o cursor venceu ou há mudança demais: reler o rótulo. */
async function gmailChanges(db: SupabaseClient, conn: Connector, r: Resource, token: string, deps: Deps, labels: Map<string, string>) {
  const touched = new Set<string>(), deleted = new Set<string>();
  const relevant = (l: string[] | undefined) => !!l?.some((x) => x === r.external_id || DISCARDED.includes(x));
  let page = "", historyId = "";
  for (let i = 0; i < LIMITS.historyPages; i++) {
    let res: { history?: History[]; nextPageToken?: string; historyId?: string };
    try {
      // Sem filtro por rótulo na chamada: remoções e exclusões são filtradas aqui.
      res = await get(deps.fetch, token, `${GMAIL}/history`, { startHistoryId: r.cursor.historyId!, maxResults: "500", pageToken: page });
    } catch (e) {
      if (e instanceof ProviderError && e.status === 404) return false;
      throw e;
    }
    for (const h of res.history ?? []) {
      for (const x of h.messagesDeleted ?? []) deleted.add(x.message.id);
      for (const x of h.messagesAdded ?? []) if (x.message.labelIds?.includes(r.external_id)) touched.add(x.message.id);
      for (const x of [...(h.labelsAdded ?? []), ...(h.labelsRemoved ?? [])]) if (relevant(x.labelIds)) touched.add(x.message.id);
    }
    historyId = res.historyId ?? historyId;
    if (!(page = res.nextPageToken ?? "")) break;
  }
  if (page || !historyId) return false;
  const known = new Map((await knownMessages(db, conn, [...new Set([...touched, ...deleted])])).map((k) => [k.external_id, k]));
  const changed = [...touched].filter((id) => !deleted.has(id));
  if (changed.length > LIMITS.gmailNew) return false;
  await markRemoved(db, conn.workspace_id, [...deleted].flatMap((id) => {
    const k = known.get(id);
    return k && !k.removed_at ? [k.id] : [];
  }));
  for (const id of changed) await applyMessage(db, conn, r, token, deps, id, known.get(id), labels);
  await saveCursor(db, conn, r, { historyId });
  return true;
}

const saveCursor = async (db: SupabaseClient, conn: Connector, r: Resource, cursor: Resource["cursor"]) =>
  ok(await db.from("connector_resources").update({ cursor }).eq("workspace_id", conn.workspace_id).eq("id", r.id));

/** Completa anexos de mensagens já gravadas, aos poucos (o histórico não volta a listá-las). */
async function backfillFiles(db: SupabaseClient, conn: Connector, r: Resource, token: string, deps: Deps, labels: Map<string, string>) {
  const pending: KnownMessage[] = [];
  for (let from = 0; pending.length < LIMITS.mailBackfill; from += 500) {
    const page = ok<KnownMessage[]>(await db.from("connector_items").select("id,external_id,resource_id,data,erased_at,removed_at")
      .eq("workspace_id", conn.workspace_id).eq("resource_id", r.id).is("removed_at", null).is("erased_at", null)
      .order("synced_at").order("id").range(from, from + 499));
    pending.push(...page.filter(filesPending));
    if (page.length < 500) break;
  }
  for (const k of pending.slice(0, LIMITS.mailBackfill)) {
    // Uma mensagem antiga com problema não trava as demais.
    try {
      await applyMessage(db, conn, r, token, deps, k.external_id, k, labels, true);
    } catch (e) {
      console.error("anexos antigos", k.id, e instanceof Error ? e.message : e);
    }
  }
}

async function syncGmail(db: SupabaseClient, conn: Connector, r: Resource, token: string, deps: Deps, labels: Map<string, string>) {
  if (!(r.cursor?.historyId && await gmailChanges(db, conn, r, token, deps, labels))) await readGmailLabel(db, conn, r, token, deps, labels);
  await backfillFiles(db, conn, r, token, deps, labels);
}

/** Releitura completa do rótulo. */
async function readGmailLabel(db: SupabaseClient, conn: Connector, r: Resource, token: string, deps: Deps, labels: Map<string, string>) {
  // O marcador é pego antes da listagem: o que mudar durante a leitura reaparece no histórico.
  const { historyId } = await get<{ historyId?: string }>(deps.fetch, token, `${GMAIL}/profile`);
  const listed: string[] = [];
  let page = "";
  for (let i = 0; i < LIMITS.gmailPages; i++) {
    const res = await get<{ messages?: { id: string }[]; nextPageToken?: string }>(deps.fetch, token, `${GMAIL}/messages`,
      { labelIds: r.external_id, maxResults: String(LIMITS.gmailListed), pageToken: page });
    listed.push(...(res.messages ?? []).map((m) => m.id));
    if (!(page = res.nextPageToken ?? "")) break;
  }
  const known = new Map((await knownMessages(db, conn, listed)).map((k) => [k.external_id, k]));
  const pending = listed.filter((id) => unread(known.get(id)));
  // Gravadas neste rótulo que não voltaram na listagem completa: apagadas ou movidas.
  const inList = new Set(listed);
  const gone = page ? [] : (await fetchAll<KnownMessage>((a, b) => db.from("connector_items").select("id,external_id,resource_id,data,erased_at,removed_at")
    .eq("workspace_id", conn.workspace_id).eq("resource_id", r.id).is("removed_at", null).is("erased_at", null).order("id").range(a, b)))
    .filter((k) => !inList.has(k.external_id));
  // Uma a uma: falha no meio não perde as anteriores.
  for (const id of pending.slice(0, LIMITS.gmailNew)) await applyMessage(db, conn, r, token, deps, id, known.get(id), labels);
  for (const k of gone.slice(0, LIMITS.gmailNew)) await applyMessage(db, conn, r, token, deps, k.external_id, k, labels);
  // Só passa ao modo incremental quando não sobrou nada para trás.
  const done = pending.length <= LIMITS.gmailNew && gone.length <= LIMITS.gmailNew;
  await saveCursor(db, conn, r, done && historyId ? { historyId } : {});
}

type DriveFile = { id: string; name: string; mimeType: string; modifiedTime?: string; version?: string; md5Checksum?: string; size?: string; trashed?: boolean };
const DRIVE_FIELDS = "id,name,mimeType,modifiedTime,version,md5Checksum,size,trashed";
const driveFound = (x: DriveFile): Found => ({
  external_id: x.id, version: x.version ?? x.modifiedTime ?? "", title: clip(x.name), occurred_at: iso(x.modifiedTime),
  data: { mimeType: x.mimeType, size: x.size ?? null, md5: x.md5Checksum ?? null }, emails: [],
});

async function downloadFile(deps: Deps, token: string, id: string, exportAs: string | null, max: number) {
  const file = `${DRIVE}/files/${encodeURIComponent(id)}`;
  const url = exportAs ? `${file}/export?mimeType=${exportAs}` : `${file}?alt=media`;
  const res = await deps.fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new ProviderError(`O Drive respondeu ${res.status}.`, res.status);
  // Recusa antes de carregar, quando o tamanho vem informado.
  if (Number(res.headers.get("content-length") ?? 0) > max) throw new Error(`Arquivo acima de ${max / 1024 / 1024} MB.`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > max) throw new Error(`Arquivo acima de ${max / 1024 / 1024} MB.`);
  return bytes;
}

type FileData = { mimeType: string; text?: string; textStatus?: TextStatus; [k: string]: unknown };

/** Texto dos documentos selecionados. Só baixa o que mudou; o que falhar ou sobrar fica para a próxima. */
async function indexTexts(db: SupabaseClient, conn: Connector, files: DriveFile[], token: string, deps: Deps): Promise<Found[]> {
  const known = new Map((await selectIn<{ external_id: string; version: string; data: FileData; erased_at: string | null }>(files.map((f) => f.id),
    (part) => db.from("connector_items").select("external_id,version,data,erased_at").eq("workspace_id", conn.workspace_id)
      .eq("connection_id", conn.id).in("external_id", part))).map((k) => [k.external_id, k]));
  let budget = LIMITS.driveTexts;
  const found: Found[] = [];
  for (const file of files) {
    const item = driveFound(file);
    const before = known.get(file.id);
    found.push(item);
    if (isUnsupportedDocument(file.mimeType)) item.data.textStatus = "unsupported";
    if (before?.erased_at || !isTextDocument(file.mimeType)) continue;
    if (before && before.version === item.version && ["indexed", "too_big", "unreadable"].includes(before.data.textStatus ?? "")) {
      const { text, textStatus, textHash, textTruncated } = before.data;
      Object.assign(item.data, { text, textStatus, textHash, textTruncated });
    } else if (Number(file.size ?? 0) > maxBytes(documentKind(file.mimeType) ?? "text")) {
      item.data.textStatus = "too_big";
    } else if (budget-- > 0) {
      try {
        const kind = documentKind(file.mimeType) ?? "text";
        const bytes = await downloadFile(deps, token, file.id, isGoogleDoc(file.mimeType) ? "text/plain" : null, maxBytes(kind));
        const read = textFields(bytes, kind, TEXT_LIMITS.document);
        Object.assign(item.data, read, read.text ? { textHash: sha256(read.text) } : {});
      } catch (e) {
        Object.assign(item.data, { textStatus: "error", textError: (e instanceof Error ? e.message : "Falha.").slice(0, 200) });
      }
    } else {
      item.data.textStatus = "pending";
    }
  }
  return found;
}

async function syncDrive(db: SupabaseClient, conn: Connector, r: Resource, token: string, deps: Deps) {
  const files: DriveFile[] = [];
  let complete = true;
  if (r.kind === "file") {
    try {
      const x = await get<DriveFile>(deps.fetch, token, `${DRIVE}/files/${encodeURIComponent(r.external_id)}`, { fields: DRIVE_FIELDS });
      if (!x.trashed) files.push(x);
    } catch (e) {
      // Apagado ou sem acesso: o Drive responde 404. 403 também é limite de uso, então vira erro comum.
      if (!(e instanceof ProviderError && e.status === 404)) throw e;
    }
  } else {
    let page = "";
    for (let i = 0; i < LIMITS.drivePages; i++) {
      const res = await get<{ files?: DriveFile[]; nextPageToken?: string }>(deps.fetch, token, `${DRIVE}/files`, {
        q: `'${r.external_id.replace(/[^\w-]/g, "")}' in parents and trashed = false`, pageSize: "100",
        orderBy: "modifiedTime desc", fields: `nextPageToken,files(${DRIVE_FIELDS})`, pageToken: page,
      });
      files.push(...(res.files ?? []).filter((x) => x.mimeType !== FOLDER));
      if (!(page = res.nextPageToken ?? "")) break;
    }
    complete = !page;
  }
  await store(db, conn, r, "file", await indexTexts(db, conn, files, token, deps));
  if (!complete) return;
  const seen = new Set(files.map((x) => x.id));
  const stored = ok<{ id: string; external_id: string }[]>(await db.from("connector_items").select("id,external_id")
    .eq("workspace_id", conn.workspace_id).eq("resource_id", r.id).is("removed_at", null).limit(2000));
  await markRemoved(db, conn.workspace_id, stored.filter((s) => !seen.has(s.external_id)).map((s) => s.id));
}

type CalendarEvent = {
  id: string; status?: string; summary?: string; location?: string; etag?: string;
  start?: { dateTime?: string; date?: string }; end?: { dateTime?: string; date?: string };
  attendees?: { email?: string }[]; organizer?: { email?: string };
};

async function syncCalendar(db: SupabaseClient, conn: Connector, r: Resource, token: string, deps: Deps) {
  let cursor = r.cursor ?? {};
  const url = `${CALENDAR}/calendars/${encodeURIComponent(r.external_id)}/events`;
  // A primeira leitura vai de 30 dias atrás a um ano à frente; depois vale o syncToken do Google.
  const now = (deps.now ?? new Date()).getTime();
  let reset = false;
  for (let i = 0; i < LIMITS.calendarPages; i++) {
    let res: { items?: CalendarEvent[]; nextPageToken?: string; nextSyncToken?: string };
    // O pageToken só vale com os mesmos parâmetros: a janela fica guardada no cursor.
    if (!cursor.syncToken && !cursor.timeMin) {
      cursor = { timeMin: new Date(now - 30 * 864e5).toISOString(), timeMax: new Date(now + 365 * 864e5).toISOString() };
    }
    try {
      res = await get(deps.fetch, token, url, {
        singleEvents: "true", maxResults: "100", pageToken: cursor.pageToken ?? "",
        ...(cursor.syncToken ? { syncToken: cursor.syncToken } : { timeMin: cursor.timeMin!, timeMax: cursor.timeMax! }),
      });
    } catch (e) {
      const expired = e instanceof ProviderError && (e.status === 410 || (e.status === 400 && !!cursor.pageToken));
      if (!expired || reset) throw e;
      reset = true;
      cursor = {};
      // Tudo o que não voltar na leitura nova deixa de valer.
      const stored = ok<{ id: string }[]>(await db.from("connector_items").select("id")
        .eq("workspace_id", conn.workspace_id).eq("resource_id", r.id).is("removed_at", null).limit(2000));
      await markRemoved(db, conn.workspace_id, stored.map((x) => x.id));
      ok(await db.from("connector_resources").update({ cursor }).eq("workspace_id", conn.workspace_id).eq("id", r.id));
      continue;
    }
    const events = res.items ?? [];
    await store(db, conn, r, "event", events.filter((e) => e.status !== "cancelled").map((e) => ({
      external_id: e.id, version: e.etag ?? "", title: clip(e.summary), occurred_at: iso(e.start?.dateTime ?? e.start?.date),
      data: { start: e.start?.dateTime ?? e.start?.date ?? null, end: e.end?.dateTime ?? e.end?.date ?? null, location: clip(e.location) },
      emails: addresses([e.organizer?.email, ...(e.attendees ?? []).map((a) => a.email)].filter(Boolean).join(" ")),
    })));
    const cancelled = events.filter((e) => e.status === "cancelled").map((e) => e.id);
    const gone = await selectIn<{ id: string }>(cancelled, (part) => db.from("connector_items").select("id")
      .eq("workspace_id", conn.workspace_id).eq("connection_id", conn.id).in("external_id", part));
    await markRemoved(db, conn.workspace_id, gone.map((g) => g.id));
    // O cursor só anda depois que a página está gravada.
    cursor = res.nextPageToken ? { ...cursor, pageToken: res.nextPageToken } : { syncToken: res.nextSyncToken };
    ok(await db.from("connector_resources").update({ cursor }).eq("workspace_id", conn.workspace_id).eq("id", r.id));
    if (!res.nextPageToken) break;
  }
}

/** Um recurso com erro não impede os outros; o erro fica visível no painel e é devolvido. */
export async function syncConnector(db: SupabaseClient, conn: Connector, deps: Deps) {
  // Conexão de escrita não sincroniza nada.
  if (isWriteService(conn.provider)) return { resources: 0, errors: [] as string[] };
  const token = await accessToken(db, conn, deps);
  const resources = ok<Resource[]>(await db.from("connector_resources").select("*")
    .eq("workspace_id", conn.workspace_id).eq("connection_id", conn.id).order("created_at").limit(100));
  const errors: string[] = [];
  const labels = new Map(resources.filter((r) => r.kind === "label").map((r) => [r.external_id, r.id]));
  for (const r of resources) {
    if ((await getConnector(db, conn.workspace_id, conn.id))?.status === "disabled") break;
    let problem: string | null = null;
    try {
      if (conn.provider === "google_gmail") await syncGmail(db, conn, r, token, deps, labels);
      else if (conn.provider === "google_drive") await syncDrive(db, conn, r, token, deps);
      else if (conn.provider === "google_business") await syncReviews(db, conn, r, token, deps);
      else await syncCalendar(db, conn, r, token, deps);
    } catch (e) {
      problem = (e instanceof Error ? e.message : String(e)).slice(0, 500);
      errors.push(`${r.name}: ${problem}`);
    }
    ok(await db.from("connector_resources").update({ last_error: problem, ...(problem ? {} : { last_synced_at: new Date().toISOString() }) })
      .eq("workspace_id", conn.workspace_id).eq("id", r.id));
  }
  if (conn.provider === "google_calendar") await syncReminders(db, conn.workspace_id, conn.id, deps.now);
  ok(await db.from("connections").update({ status: "connected", last_checked_at: new Date().toISOString(), last_error: errors[0]?.slice(0, 500) ?? null })
    .eq("workspace_id", conn.workspace_id).eq("id", conn.id).neq("status", "disabled"));
  return { resources: resources.length, errors };
}

/**
 * Bloqueia aqui primeiro (situação, token e o que foi lido); depois tenta revogar no Google.
 * A revogação do Google vale para todas as permissões da conta neste app, então ela é pulada
 * enquanto houver outra conexão Google (inclusive Google Ads) que pode usar a mesma autorização.
 */
export async function disconnect(db: SupabaseClient, conn: Connector, f: Fetch) {
  // A mesma conta Google pode estar ligada em outra operação: revogar lá em cima derrubaria as duas.
  const account = ok<{ config: { account?: string } }>(await db.from("connections").select("config").eq("id", conn.id).single()).config?.account;
  const others = ok<{ id: string; provider: string; config: { account?: string } }[]>(await db.from("connections").select("id,provider,config")
    .in("provider", PROVIDERS).neq("id", conn.id).in("status", ["connected", "error"]).limit(1000));
  // O Perfil da Empresa é identificado por outro código que não o e-mail: sem como comparar, não revoga lá em cima.
  const shared = conn.provider === "google_business" || others.some((o) => o.provider === "google_business")
    || (!!account && others.some((o) => o.config?.account === account));
  ok(await db.from("connections").update({ status: "disabled", last_error: null, permissions: [], config: {}, display_name: ALL_SERVICES[conn.provider].label })
    .eq("workspace_id", conn.workspace_id).eq("id", conn.id));
  const secret = await readSecret(db, conn);
  ok(await db.from("connection_secrets").delete().eq("connection_id", conn.id));
  await purge(db, conn);
  if (!secret?.refresh_token) return "Desconectado.";
  const siblings = ok<{ id: string }[]>(await db.from("connections").select("id")
    .in("provider", [...PROVIDERS, "google_ads"]).eq("workspace_id", conn.workspace_id).neq("id", conn.id).in("status", ["connected", "error"]));
  const manual = "Para encerrar o acesso também no Google, remova o aplicativo em myaccount.google.com/permissions.";
  if (siblings.length || shared) return `Desconectado aqui: o token e o que foi lido foram apagados. ${manual}`;
  return await revokeToken(f, secret.refresh_token)
    ? "Desconectado e acesso revogado no Google."
    : `Desconectado aqui, mas o Google não confirmou a revogação. ${manual}`;
}

export async function linkItem(db: SupabaseClient, ws: string, itemId: string, companyId: string | null, opportunityId: string | null) {
  let company = companyId;
  if (opportunityId) {
    const o = ok<{ company_id: string | null } | null>(await db.from("opportunities").select("company_id").eq("workspace_id", ws).eq("id", opportunityId).maybeSingle());
    if (!o) throw new Error("Oportunidade não encontrada.");
    company = company ?? o.company_id;
  }
  // Chaves compostas (workspace, id) barram registro de outra operação.
  ok(await db.from("connector_items").update({ company_id: company, opportunity_id: opportunityId }).eq("workspace_id", ws).eq("id", itemId));
  const item = ok<{ connection_id: string; kind: string } | null>(
    await db.from("connector_items").select("connection_id,kind").eq("workspace_id", ws).eq("id", itemId).maybeSingle());
  if (item?.kind === "event") await syncReminders(db, ws, item.connection_id);
}

/** O id da tarefa é o do item: repetir não duplica. */
export async function taskFromItem(db: SupabaseClient, ws: string, itemId: string) {
  const item = ok<{ id: string; title: string; opportunity_id: string | null } | null>(
    await db.from("connector_items").select("id,title,opportunity_id").eq("workspace_id", ws).eq("id", itemId).maybeSingle());
  if (!item) throw new Error("Item não encontrado.");
  ok(await db.from("tasks").upsert({ id: item.id, workspace_id: ws, opportunity_id: item.opportunity_id, title: `Responder/tratar: ${item.title}`.slice(0, 200) },
    { onConflict: "id", ignoreDuplicates: true }));
}

const SHEETS: Record<string, "csv" | "xlsx"> = {
  "text/csv": "csv", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.google-apps.spreadsheet": "csv",
};
export const isSheet = (mime: unknown) => typeof mime === "string" && Object.hasOwn(SHEETS, mime);
const MAX_SHEET = 2 * 1024 * 1024;

/** Baixa uma planilha já selecionada, para a mesma prévia de importação do catálogo. */
export async function downloadSheet(db: SupabaseClient, ws: string, itemId: string, deps: Deps) {
  const item = UUID.test(itemId) ? ok<{ connection_id: string; external_id: string; title: string; data: { mimeType?: string }; removed_at: string | null } | null>(
    await db.from("connector_items").select("connection_id,external_id,title,data,removed_at").eq("workspace_id", ws).eq("id", itemId).maybeSingle()) : null;
  const conn = item && !item.removed_at ? await getConnector(db, ws, item.connection_id) : null;
  const mime = item?.data.mimeType ?? "";
  if (!item || !conn || !isSheet(mime)) throw new Error("Planilha não disponível no Drive conectado.");
  const token = await accessToken(db, conn, deps);
  const bytes = await downloadFile(deps, token, item.external_id, mime === "application/vnd.google-apps.spreadsheet" ? "text/csv" : null, MAX_SHEET);
  return { name: SHEETS[mime] === "xlsx" ? `${item.title}.xlsx` : `${item.title}.csv`, bytes };
}


/** Grava o resultado em `config.test`; conectar de novo ou desconectar apaga. */
export type ConnectionTest = { at: string; ok: boolean; message: string };

export const missingScopes = (conn: Connector) => ALL_SERVICES[conn.provider].scopes.filter((x) => !conn.permissions.includes(x));

/** Uma chamada mínima de leitura. Nunca religa conexão desconectada. */
export async function testConnector(db: SupabaseClient, conn: Connector, deps: Deps): Promise<ConnectionTest> {
  let passed = false, message = "";
  try {
    if (!deps.client.clientId || !deps.client.clientSecret) throw new Error("Não configurado: faltam as credenciais OAuth no servidor.");
    const token = await accessToken(db, conn, deps);
    const account = await accountOf(conn.provider, token, deps.fetch);
    const config = ok<{ config: { account?: string } }>(await db.from("connections").select("config").eq("id", conn.id).single()).config;
    if (config?.account && config.account !== sha256(account.toLowerCase())) {
      throw new Error("A autorização responde por outra conta. Autorize de novo.");
    }
    if (missingScopes(conn).length) throw new Error("Falta permissão. Autorize de novo (será preciso reconectar).");
    passed = true;
    message = "Conexão respondeu normalmente.";
  } catch (e) {
    message = (e instanceof Error ? e.message : "Falha no teste.").slice(0, 500);
  }
  const result = { at: (deps.now ?? new Date()).toISOString(), ok: passed, message };
  const row = ok<{ config: Record<string, unknown> } | null>(await db.from("connections").select("config")
    .eq("workspace_id", conn.workspace_id).eq("id", conn.id).neq("status", "disabled").maybeSingle());
  if (row) {
    ok(await db.from("connections").update({
      config: { ...row.config, test: result }, last_checked_at: result.at, last_error: passed ? null : message,
      ...(passed ? { status: "connected" } : {}),
    }).eq("workspace_id", conn.workspace_id).eq("id", conn.id).neq("status", "disabled"));
  }
  return result;
}

/** 9h no fuso da operação, para evento de dia inteiro. */
function morningOf(day: string, timeZone: string) {
  const guess = new Date(`${day}T09:00:00Z`);
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
    .formatToParts(guess).map((p) => [p.type, p.value]));
  const shown = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute));
  return new Date(guess.getTime() * 2 - shown);
}

type EventItem = {
  id: string; title: string; data: { start?: string | null }; removed_at: string | null; erased_at: string | null;
  company_id: string | null; contact_id: string | null; opportunity_id: string | null;
};
type Reminder = { id: string; dedupe_key: string; title: string; due_at: string | null; done_at: string | null; opportunity_id: string | null };

const REMINDER_DAYS = 14;

/**
 * Lembretes (tarefas) dos próximos eventos ligados ao CRM, uma hora antes. Evento sem vínculo não gera
 * tarefa: a agenda é visível só a proprietário e gerente, e as tarefas também ao comercial.
 * Remarcado muda o prazo; cancelado ou desvinculado apaga o que está em aberto; concluído não reabre.
 */
export async function syncReminders(db: SupabaseClient, ws: string, connectionId: string, now = new Date()) {
  const events = await fetchAll<EventItem>((a, b) => db.from("connector_items")
    .select("id,title,data,removed_at,erased_at,company_id,contact_id,opportunity_id")
    .eq("workspace_id", ws).eq("connection_id", connectionId).eq("kind", "event").order("id").range(a, b));
  if (!events.length) return;
  const zone = ok<{ timezone: string | null } | null>(await db.from("workspaces").select("timezone").eq("id", ws).maybeSingle())?.timezone
    || "America/Sao_Paulo";
  const existing = new Map((await selectIn<Reminder>(events.map((e) => reminderKey(e.id)), (part) => db.from("tasks")
    .select("id,dedupe_key,title,due_at,done_at,opportunity_id").eq("workspace_id", ws).in("dedupe_key", part))).map((t) => [t.dedupe_key, t]));
  for (const e of events) {
    const key = reminderKey(e.id), task = existing.get(key);
    if (task?.done_at) continue;
    const start = e.data.start;
    const allDay = start?.length === 10;
    const at = start ? (allDay ? morningOf(start, zone) : new Date(new Date(start).getTime() - 3600e3)) : null;
    // Só cria para o que ainda não começou e está perto; o resto entra numa próxima sincronização.
    const upcoming = !!at && at.getTime() + 3600e3 > now.getTime() && at.getTime() < now.getTime() + REMINDER_DAYS * 864e5;
    const linked = !!(e.company_id || e.contact_id || e.opportunity_id);
    if (e.removed_at || e.erased_at || !linked) {
      if (task) ok(await db.from("tasks").delete().eq("workspace_id", ws).eq("id", task.id));
      continue;
    }
    if (!at || (!task && !upcoming)) continue;
    const values = { title: `Agenda: ${e.title}`.slice(0, 200), due_at: at.toISOString(), opportunity_id: e.opportunity_id };
    if (!task) {
      const r = await db.from("tasks").insert({ workspace_id: ws, dedupe_key: key, ...values });
      if (r.error && r.error.code !== "23505") throw new Error(r.error.message);
    } else if (task.title !== values.title || task.opportunity_id !== values.opportunity_id
      || new Date(task.due_at ?? 0).getTime() !== at.getTime()) {
      ok(await db.from("tasks").update(values).eq("workspace_id", ws).eq("id", task.id));
    }
  }
}

/** `null` = migração 0049 ainda não aplicada. */
export async function meetingLinks(db: SupabaseClient, ws: string): Promise<{ id: string; title: string; connector_item_id: string | null }[] | null> {
  const r = await db.from("meetings").select("id,title,connector_item_id").eq("workspace_id", ws)
    .neq("status", "revoked").order("created_at", { ascending: false }).limit(200);
  if (r.error) {
    if (missingColumn(r.error) || missingTable(r.error)) return null;
    throw new Error(r.error.message);
  }
  return r.data as { id: string; title: string; connector_item_id: string | null }[];
}

/** Liga o evento a uma reunião já registrada (a autorização é registrada lá; nada é criado aqui). Vazio desfaz. */
export async function linkMeeting(db: SupabaseClient, ws: string, itemId: string, meetingId: string | null) {
  const item = UUID.test(itemId) ? ok<{ kind: string; erased_at: string | null } | null>(
    await db.from("connector_items").select("kind,erased_at").eq("workspace_id", ws).eq("id", itemId).maybeSingle()) : null;
  if (item?.kind !== "event" || item.erased_at) throw new Error("Evento não encontrado.");
  if (meetingId && (!UUID.test(meetingId) || !ok(await db.from("meetings").select("id").eq("workspace_id", ws).eq("id", meetingId)
    .neq("status", "revoked").maybeSingle()))) throw new Error("Reunião não encontrada.");
  const clear = await db.from("meetings").update({ connector_item_id: null }).eq("workspace_id", ws).eq("connector_item_id", itemId);
  if (clear.error) throw new Error(missingColumn(clear.error) ? "Aplique a migração 0049 para ligar reuniões a eventos." : clear.error.message);
  if (meetingId) ok(await db.from("meetings").update({ connector_item_id: itemId }).eq("workspace_id", ws).eq("id", meetingId));
}
