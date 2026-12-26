import type { SupabaseClient } from "@supabase/supabase-js";
import { decrypt, encrypt } from "@/lib/crypto";
import { env } from "@/lib/env";
import { digits, GOOGLE_API_VERSION, search, type GoogleAuth } from "./google";
import { json, type Fetch } from "./http";
import { actId, META_API_VERSION, META_SCOPES, metaGet } from "./meta";

export type AdProvider = "google_ads" | "instagram_ads";
export type Connection = {
  id: string; workspace_id: string; provider: AdProvider; external_account_id: string; display_name: string;
  status: string; config: Record<string, string>; permissions: string[]; last_checked_at: string | null; last_error: string | null;
};
export type Secret = { refresh_token?: string; access_token?: string; expires_at?: string; scope?: string };

/** Só com cliente service_role: connection_secrets não tem política de RLS. */
export async function saveSecret(admin: SupabaseClient, connectionId: string, secret: Secret) {
  const { error } = await admin.from("connection_secrets").upsert(
    { connection_id: connectionId, ciphertext: encrypt(JSON.stringify(secret)), updated_at: new Date().toISOString() }, { onConflict: "connection_id" });
  if (error) throw new Error(error.message);
}

export async function getConnection(admin: SupabaseClient, workspaceId: string, id: string): Promise<Connection | null> {
  // O id vem da URL: algo que não é UUID é "não encontrada", não erro do banco.
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return null;
  const { data, error } = await admin.from("connections").select("*").eq("workspace_id", workspaceId).eq("id", id)
    .in("provider", ["google_ads", "instagram_ads"]).maybeSingle();
  if (error) throw new Error(error.message);
  return data as Connection | null;
}

/** `conn` precisa ter vindo de consulta filtrada por workspace. */
async function readSecret(admin: SupabaseClient, conn: Connection): Promise<Secret> {
  const { data, error } = await admin.from("connection_secrets").select("ciphertext").eq("connection_id", conn.id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Conexão sem token. Refaça a autorização.");
  return JSON.parse(decrypt(data.ciphertext));
}

export async function googleAuth(admin: SupabaseClient, conn: Connection, f: Fetch = fetch): Promise<GoogleAuth> {
  const secret = await readSecret(admin, conn);
  const token = await json<{ access_token: string }>(f, "https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "refresh_token", refresh_token: secret.refresh_token ?? "",
      client_id: env("GOOGLE_OAUTH_CLIENT_ID"), client_secret: env("GOOGLE_OAUTH_CLIENT_SECRET"),
    }),
  });
  return {
    accessToken: token.access_token, loginCustomerId: conn.config.loginCustomerId || undefined,
    developerToken: process.env.GOOGLE_ADS_DEVELOPER_TOKEN || undefined,
  };
}

export async function metaToken(admin: SupabaseClient, conn: Connection) {
  const s = await readSecret(admin, conn);
  if (!s.access_token) throw new Error("Conexão sem token. Refaça a autorização.");
  if (s.expires_at && Date.parse(s.expires_at) < Date.now()) throw new Error("Token da Meta expirado. Refaça a autorização.");
  return s.access_token;
}

/** Somente leitura: confere acesso à conta, permissões, moeda e fuso. */
export async function checkConnection(admin: SupabaseClient, conn: Connection, f: Fetch = fetch) {
  const patch: Record<string, unknown> = { last_checked_at: new Date().toISOString() };
  try {
    if (conn.provider === "google_ads") {
      const auth = await googleAuth(admin, conn, f);
      const rows = await search<{ customer: { currencyCode?: string; timeZone?: string } }>(f, auth,
        digits(conn.external_account_id), "SELECT customer.id, customer.currency_code, customer.time_zone FROM customer LIMIT 1");
      const scope = (await readSecret(admin, conn)).scope ?? "";
      Object.assign(patch, {
        status: "connected", last_error: null, api_version: GOOGLE_API_VERSION,
        permissions: scope.split(" ").filter(Boolean),
        config: { ...conn.config, currency: rows[0]?.customer.currencyCode ?? "", timezone: rows[0]?.customer.timeZone ?? "" },
      });
    } else {
      const token = await metaToken(admin, conn);
      const acct = await metaGet<{ currency?: string; timezone_name?: string }>(f, token,
        actId(conn.external_account_id), { fields: "account_status,currency,timezone_name" });
      const perms = await metaGet<{ data: { permission: string; status: string }[] }>(f, token, "me/permissions");
      const granted = perms.data.filter((p) => p.status === "granted").map((p) => p.permission);
      const missing = META_SCOPES.filter((s) => !granted.includes(s));
      Object.assign(patch, {
        status: missing.length ? "error" : "connected", api_version: META_API_VERSION, permissions: granted,
        last_error: missing.length ? `Permissões ausentes: ${missing.join(", ")}` : null,
        config: { ...conn.config, currency: acct.currency ?? "", timezone: acct.timezone_name ?? "" },
      });
    }
  } catch (e) {
    Object.assign(patch, { status: "error", last_error: (e instanceof Error ? e.message : String(e)).slice(0, 500) });
  }
  const { error } = await admin.from("connections").update(patch).eq("workspace_id", conn.workspace_id).eq("id", conn.id);
  if (error) throw new Error(error.message);
  return patch.status as string;
}
