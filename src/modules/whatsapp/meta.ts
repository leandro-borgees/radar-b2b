import type { SupabaseClient } from "@supabase/supabase-js";
import { decrypt } from "@/lib/crypto";

/** Versão usada nos exemplos oficiais conferidos em 20/12/2026. */
export const API_VERSION = "v27.0";
const BASE = `https://graph.facebook.com/${API_VERSION}`;

/** definitive = a API recusou; caso contrário o resultado é desconhecido e não se reenvia sozinho. */
export class MetaError extends Error {
  constructor(message: string, readonly definitive: boolean) { super(message); }
}

export async function graph<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}/${path}`, {
      ...init, headers: { ...init.headers, authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new MetaError("Sem resposta da Meta.", false);
  }
  const body = (await res.json().catch(() => null)) as (T & { error?: { message?: string; code?: number } }) | null;
  if (!res.ok || !body) {
    throw new MetaError(
      `Meta ${res.status}: ${body?.error?.code ?? ""} ${body?.error?.message ?? "resposta inválida"}`.slice(0, 300),
      res.status >= 400 && res.status < 500,
    );
  }
  return body;
}

export type Connection = {
  id: string; external_account_id: string; display_name: string; status: string; api_version: string | null;
  config: { waba_id?: string }; last_checked_at: string | null; last_error: string | null;
};

export async function getConnection(admin: SupabaseClient, workspaceId: string): Promise<Connection | null> {
  const { data, error } = await admin.from("connections")
    .select("id, external_account_id, display_name, status, api_version, config, last_checked_at, last_error")
    .eq("workspace_id", workspaceId).eq("provider", "whatsapp");
  if (error) throw new Error(error.message);
  const list = (data ?? []) as Connection[];
  return list.find((c) => c.status === "connected") ?? list.find((c) => c.status !== "disabled") ?? list[0] ?? null;
}

/** O id da conexão precisa ter vindo de consulta já filtrada por workspace. */
export async function getToken(admin: SupabaseClient, connectionId: string): Promise<string | null> {
  const { data, error } = await admin.from("connection_secrets").select("ciphertext").eq("connection_id", connectionId).maybeSingle();
  if (error) throw new Error(error.message);
  return data ? decrypt(data.ciphertext as string) : null;
}

/** Confirma que o token enxerga o número dentro da conta WhatsApp informada. */
export async function checkAssets(token: string, wabaId: string, phoneNumberId: string) {
  const r = await graph<{ data?: { id: string; display_phone_number?: string; verified_name?: string }[] }>(
    token, `${encodeURIComponent(wabaId)}/phone_numbers`);
  const phone = r.data?.find((p) => p.id === phoneNumberId);
  if (!phone) throw new MetaError("O token não tem acesso a este número nesta conta WhatsApp.", true);
  return phone;
}

/** Tipos da página oficial de mídia (limites de documento reduzidos ao teto do formulário). */
export const MEDIA_LIMITS: Record<string, { kind: "image" | "document"; max: number }> = {
  "image/jpeg": { kind: "image", max: 5e6 },
  "image/png": { kind: "image", max: 5e6 },
  "application/pdf": { kind: "document", max: 25e6 },
  "text/plain": { kind: "document", max: 25e6 },
  "application/msword": { kind: "document", max: 25e6 },
  "application/vnd.ms-excel": { kind: "document", max: 25e6 },
  "application/vnd.ms-powerpoint": { kind: "document", max: 25e6 },
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": { kind: "document", max: 25e6 },
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": { kind: "document", max: 25e6 },
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": { kind: "document", max: 25e6 },
};
