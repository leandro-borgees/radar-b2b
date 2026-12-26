/**
 * Conexões Google de um workspace: autorização, seleção de recursos, sincronização e desconexão.
 * Exige cliente service_role (`db`); o workspace e o papel são conferidos por quem chama.
 * Tudo o que vem do Google é dado de terceiros: é gravado como texto e nunca é interpretado.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { decrypt, sha256 } from "@/lib/crypto";
import { saveSecret, type Secret } from "@/modules/ads/connections";
import type { Fetch } from "@/modules/ads/http";
import { CALENDAR, DRIVE, get, GMAIL, ProviderError, refresh, revokeToken, SERVICES, type Client, type Service } from "./google";

export type Connector = {
  id: string; workspace_id: string; provider: Service; display_name: string; status: string;
  permissions: string[]; last_checked_at: string | null; last_error: string | null;
};
export type Resource = {
  id: string; connection_id: string; kind: "label" | "folder" | "file" | "calendar"; external_id: string; name: string;
  cursor: { syncToken?: string; pageToken?: string; timeMin?: string; timeMax?: string }; last_synced_at: string | null; last_error: string | null;
};
export type Deps = { fetch: Fetch; client: Client; now?: Date };

const PROVIDERS = Object.keys(SERVICES);
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** Limites por recurso e por execução: o que sobrar entra na próxima. */
export const LIMITS = { gmailListed: 500, gmailPages: 2, gmailNew: 50, drivePages: 10, calendarPages: 10 };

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
export async function ensureConnector(db: SupabaseClient, ws: string, service: Service): Promise<Connector> {
  const find = () => db.from("connections").select("*").eq("workspace_id", ws).eq("provider", service).maybeSingle();
  const found = ok<Connector | null>(await find());
  if (found) return found;
  ok(await db.from("connections").upsert(
    { workspace_id: ws, provider: service, external_account_id: ws, display_name: SERVICES[service].label },
    { onConflict: "provider,external_account_id", ignoreDuplicates: true }));
  return ok<Connector>(await find());
}

export async function finishConnector(db: SupabaseClient, conn: Connector,
  token: { access_token: string; refresh_token?: string; scope?: string }, f: Fetch) {
  const granted = (token.scope ?? "").split(" ").filter(Boolean);
  const missing = SERVICES[conn.provider].scopes.filter((s) => !granted.includes(s));
  if (missing.length) throw new Error("Permissão não concedida. Refaça a autorização marcando todas as caixas.");
  const account = conn.provider === "google_gmail"
    ? (await get<{ emailAddress: string }>(f, token.access_token, `${GMAIL}/profile`)).emailAddress
    : conn.provider === "google_drive"
      ? (await get<{ user: { emailAddress: string } }>(f, token.access_token, `${DRIVE}/about`, { fields: "user(emailAddress)" })).user.emailAddress
      : (await get<{ id: string }>(f, token.access_token, `${CALENDAR}/users/me/calendarList/primary`)).id;
  // Trocar de conta invalida o que foi selecionado e lido da anterior.
  const fingerprint = sha256(account.toLowerCase());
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

async function purge(db: SupabaseClient, conn: Connector) {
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
  const token = await accessToken(db, conn, deps);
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
  ok(await db.from("connector_resources").delete().eq("workspace_id", ws).eq("id", id));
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

async function syncGmail(db: SupabaseClient, conn: Connector, r: Resource, token: string, deps: Deps) {
  const listed: string[] = [];
  let page = "";
  for (let i = 0; i < LIMITS.gmailPages; i++) {
    const res = await get<{ messages?: { id: string }[]; nextPageToken?: string }>(deps.fetch, token, `${GMAIL}/messages`,
      { labelIds: r.external_id, maxResults: String(LIMITS.gmailListed), pageToken: page });
    listed.push(...(res.messages ?? []).map((m) => m.id));
    if (!(page = res.nextPageToken ?? "")) break;
  }
  const known = new Set((await selectIn<{ external_id: string }>(listed, (part) => db.from("connector_items").select("external_id")
    .eq("workspace_id", conn.workspace_id).eq("connection_id", conn.id).in("external_id", part))).map((x) => x.external_id));
  // Mensagem é imutável: só se busca o que ainda não está gravado, uma a uma (falha no meio não perde as anteriores).
  for (const id of listed.filter((x) => !known.has(x)).slice(0, LIMITS.gmailNew)) {
    const url = `${GMAIL}/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Subject`;
    const m = await get<{ threadId: string; snippet?: string; internalDate?: string; payload?: { headers?: { name: string; value: string }[] } }>(
      deps.fetch, token, url);
    const header = (name: string) => clip(m.payload?.headers?.find((h) => h.name.toLowerCase() === name)?.value, 500);
    await store(db, conn, r, "message", [{
      external_id: id, version: id, title: header("subject"), occurred_at: iso(Number(m.internalDate) || undefined),
      data: { threadId: m.threadId, from: header("from"), to: header("to"), snippet: clip(m.snippet) },
      emails: addresses(`${header("from")} ${header("to")} ${header("cc")}`),
    }]);
  }
}

type DriveFile = { id: string; name: string; mimeType: string; modifiedTime?: string; version?: string; md5Checksum?: string; size?: string; trashed?: boolean };
const DRIVE_FIELDS = "id,name,mimeType,modifiedTime,version,md5Checksum,size,trashed";
const driveFound = (x: DriveFile): Found => ({
  external_id: x.id, version: x.version ?? x.modifiedTime ?? "", title: clip(x.name), occurred_at: iso(x.modifiedTime),
  data: { mimeType: x.mimeType, size: x.size ?? null, md5: x.md5Checksum ?? null }, emails: [],
});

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
  await store(db, conn, r, "file", files.map(driveFound));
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
  const token = await accessToken(db, conn, deps);
  const resources = ok<Resource[]>(await db.from("connector_resources").select("*")
    .eq("workspace_id", conn.workspace_id).eq("connection_id", conn.id).order("created_at").limit(100));
  const errors: string[] = [];
  for (const r of resources) {
    if ((await getConnector(db, conn.workspace_id, conn.id))?.status === "disabled") break;
    let problem: string | null = null;
    try {
      if (conn.provider === "google_gmail") await syncGmail(db, conn, r, token, deps);
      else if (conn.provider === "google_drive") await syncDrive(db, conn, r, token, deps);
      else await syncCalendar(db, conn, r, token, deps);
    } catch (e) {
      problem = (e instanceof Error ? e.message : String(e)).slice(0, 500);
      errors.push(`${r.name}: ${problem}`);
    }
    ok(await db.from("connector_resources").update({ last_error: problem, ...(problem ? {} : { last_synced_at: new Date().toISOString() }) })
      .eq("workspace_id", conn.workspace_id).eq("id", r.id));
  }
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
  const others = ok<{ id: string; config: { account?: string } }[]>(await db.from("connections").select("id,config")
    .in("provider", PROVIDERS).neq("id", conn.id).in("status", ["connected", "error"]).limit(1000));
  const shared = !!account && others.some((o) => o.config?.account === account);
  ok(await db.from("connections").update({ status: "disabled", last_error: null, permissions: [], config: {}, display_name: SERVICES[conn.provider].label })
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
  const file = `${DRIVE}/files/${encodeURIComponent(item.external_id)}`;
  const url = mime === "application/vnd.google-apps.spreadsheet" ? `${file}/export?mimeType=text/csv` : `${file}?alt=media`;
  const res = await deps.fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new ProviderError(`O Drive respondeu ${res.status}.`, res.status);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > MAX_SHEET) throw new Error("Arquivo acima de 2 MB.");
  return { name: SHEETS[mime] === "xlsx" ? `${item.title}.xlsx` : `${item.title}.csv`, bytes };
}

