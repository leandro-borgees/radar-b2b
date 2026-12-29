/**
 * Publicação orgânica na Página do Facebook e na conta profissional do Instagram pela Graph API oficial
 * (developers.facebook.com/docs/pages-api/posts e /docs/instagram-platform/instagram-api-with-facebook-login/content-publishing).
 * Conexão própria (`meta_social`), separada da de anúncios; o token fica cifrado em connection_secrets.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { decrypt } from "@/lib/crypto";
import { saveSecret, type Secret } from "@/modules/ads/connections";
import type { Fetch } from "@/modules/ads/http";
import { META_API_VERSION, metaGet, metaPost } from "@/modules/ads/meta";
import { NEEDS_0060 } from "./deliveries";

export const META_SOCIAL_SCOPES = ["pages_show_list", "pages_read_engagement", "pages_manage_posts", "instagram_basic", "instagram_content_publish"];

export type SocialConnection = {
  id: string; workspace_id: string; status: string; display_name: string; permissions: string[]; last_error: string | null;
  config: { pageId?: string; pageName?: string; igUserId?: string; igUsername?: string };
};

export async function socialConnection(db: SupabaseClient, ws: string): Promise<SocialConnection | null> {
  const { data, error } = await db.from("connections").select("id,workspace_id,status,display_name,permissions,config,last_error")
    .eq("workspace_id", ws).eq("provider", "meta_social").maybeSingle();
  if (error) throw new Error(error.message);
  return data as unknown as SocialConnection | null;
}

export async function ensureSocialConnection(db: SupabaseClient, ws: string): Promise<SocialConnection> {
  const found = await socialConnection(db, ws);
  if (found) return found;
  const { error } = await db.from("connections").upsert(
    { workspace_id: ws, provider: "meta_social", external_account_id: ws, display_name: "Facebook e Instagram (publicação)" },
    { onConflict: "provider,external_account_id", ignoreDuplicates: true });
  if (error) throw new Error(error.code === "23514" ? NEEDS_0060 : error.message);
  return (await socialConnection(db, ws))!;
}

/** Autorização concedida: guarda o token e confere as permissões. A Página ainda é escolhida pelo proprietário. */
export async function finishSocialConnection(db: SupabaseClient, conn: SocialConnection, secret: Secret, f: Fetch) {
  const perms = await metaGet<{ data: { permission: string; status: string }[] }>(f, secret.access_token!, "me/permissions");
  const granted = perms.data.filter((p) => p.status === "granted").map((p) => p.permission);
  const missing = ["pages_show_list", "pages_read_engagement", "pages_manage_posts"].filter((s) => !granted.includes(s));
  await saveSecret(db, conn.id, secret);
  // Nova autorização pode ser de outra conta: a Página escolhida antes deixa de valer.
  const { error } = await db.from("connections").update({
    status: missing.length ? "error" : "connected", permissions: granted, config: {}, api_version: META_API_VERSION,
    last_checked_at: new Date().toISOString(), last_error: missing.length ? `Permissões ausentes: ${missing.join(", ")}` : null,
  }).eq("workspace_id", conn.workspace_id).eq("id", conn.id);
  if (error) throw new Error(error.message);
  return missing;
}

export async function userToken(db: SupabaseClient, conn: SocialConnection) {
  const { data, error } = await db.from("connection_secrets").select("ciphertext").eq("connection_id", conn.id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Conexão sem token. Refaça a autorização.");
  const s = JSON.parse(decrypt((data as { ciphertext: string }).ciphertext)) as Secret;
  if (!s.access_token || (s.expires_at && Date.parse(s.expires_at) < Date.now())) throw new Error("Token da Meta expirado. Refaça a autorização.");
  return s.access_token;
}

type Page = { id: string; name: string; access_token: string; instagram_business_account?: { id: string; username?: string } };
/** Páginas da própria pessoa, com o token de cada uma (usado na hora, nunca guardado). */
export async function listPages(f: Fetch, token: string): Promise<Page[]> {
  const out: Page[] = [];
  let after = "";
  for (let i = 0; i < 5; i++) {
    const r = await metaGet<{ data: Page[]; paging?: { cursors?: { after?: string }; next?: string } }>(f, token, "me/accounts",
      { fields: "id,name,access_token,instagram_business_account{id,username}", limit: "100", ...(after ? { after } : {}) });
    out.push(...r.data);
    if (!r.paging?.next || !(after = r.paging.cursors?.after ?? "")) break;
  }
  return out;
}

export async function selectPage(db: SupabaseClient, conn: SocialConnection, pageId: string, f: Fetch) {
  const page = (await listPages(f, await userToken(db, conn))).find((p) => p.id === pageId);
  if (!page) return { error: "Página não encontrada nesta conta." };
  const ig = page.instagram_business_account;
  const { error } = await db.from("connections").update({
    display_name: page.name,
    config: { pageId: page.id, pageName: page.name, ...(ig ? { igUserId: ig.id, igUsername: ig.username ?? ig.id } : {}) },
  }).eq("workspace_id", conn.workspace_id).eq("id", conn.id).eq("status", "connected");
  if (error) throw new Error(error.message);
  return { ok: true as const };
}

/** Apaga o token daqui. Não revoga o aplicativo na Meta, para não derrubar a conexão de anúncios. */
export async function disconnectSocial(db: SupabaseClient, conn: SocialConnection) {
  for (const r of [
    await db.from("connections").update({ status: "disabled", config: {}, permissions: [], last_error: null }).eq("workspace_id", conn.workspace_id).eq("id", conn.id),
    await db.from("connection_secrets").delete().eq("connection_id", conn.id),
    await db.from("social_deliveries").update({ state: "revoked" }).eq("workspace_id", conn.workspace_id).eq("connection_id", conn.id).eq("state", "approved"),
  ]) if (r.error) throw new Error(r.error.message);
}

export async function pageToken(f: Fetch, token: string, pageId: string) {
  const page = (await listPages(f, token)).find((p) => p.id === pageId);
  if (!page) throw new Error("A conta não administra mais a Página escolhida.");
  return page.access_token;
}

// ---------------------------------------------------------------- chamadas de publicação
const needId = (id: string | undefined) => {
  if (!id) throw new Error("A Meta não devolveu o ID da publicação.");
  return id;
};

/** Público: cria a postagem na Página. */
export async function postToPage(f: Fetch, token: string, pageId: string, message: string, imageUrl?: string) {
  if (!imageUrl) return needId((await metaPost(f, token, `${pageId}/feed`, { message })).id);
  const r = await metaPost(f, token, `${pageId}/photos`, { url: imageUrl, caption: message }) as { id?: string; post_id?: string };
  return needId(r.post_id);
}

/** Não é público: o contêiner só aparece depois do media_publish. */
export const createContainer = async (f: Fetch, token: string, igUserId: string, imageUrl: string, caption: string) =>
  needId((await metaPost(f, token, `${igUserId}/media`, { image_url: imageUrl, caption })).id);

export const containerStatus = async (f: Fetch, token: string, id: string) =>
  (await metaGet<{ status_code?: string }>(f, token, id, { fields: "status_code" })).status_code ?? "";

/** Público: publica o contêiner no Instagram. */
export const publishContainer = async (f: Fetch, token: string, igUserId: string, containerId: string) =>
  needId((await metaPost(f, token, `${igUserId}/media_publish`, { creation_id: containerId })).id);

export async function permalink(f: Fetch, token: string, id: string, channel: "instagram" | "facebook"): Promise<string | null> {
  const field = channel === "instagram" ? "permalink" : "permalink_url";
  const r = await metaGet<Record<string, string>>(f, token, id, { fields: field });
  return r[field] ?? null;
}

/** Procura a postagem com o texto exato enviado depois da tentativa. Só vale um resultado único. */
export async function findPost(f: Fetch, token: string, channel: "instagram" | "facebook", targetId: string, text: string, since: Date) {
  const ig = channel === "instagram";
  const r = await metaGet<{ data: { id: string; caption?: string; message?: string; timestamp?: string; created_time?: string }[] }>(f, token,
    `${targetId}/${ig ? "media" : "feed"}`, { fields: ig ? "id,caption,timestamp" : "id,message,created_time", limit: "25" });
  const norm = (v?: string) => (v ?? "").replace(/\r\n/g, "\n").trim();
  const floor = since.getTime() - 5 * 60_000;
  const hits = r.data.filter((p) => norm(ig ? p.caption : p.message) === norm(text) && Date.parse((ig ? p.timestamp : p.created_time) ?? "") >= floor);
  return hits.length === 1 ? hits[0].id : null;
}
