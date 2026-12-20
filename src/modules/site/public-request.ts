import type { SupabaseClient } from "@supabase/supabase-js";
import { sha256 } from "@/lib/crypto";
import { clientIp, sameOrigin } from "./hosts";

export const reply = (body: object, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** Barreiras comuns dos POSTs públicos: origem, tamanho e limite por IP. */
export async function guard(request: Request, db: SupabaseClient, bucket: string, max: number, maxBytes = 64 * 1024) {
  if (!sameOrigin(request.headers)) return reply({ error: "Origem não permitida." }, 403);
  const length = Number(request.headers.get("content-length"));
  if (!length || length > maxBytes) return reply({ error: "Envio grande demais." }, 413);
  const { data, error } = await db.rpc("hit_rate_limit",
    { p_bucket: `${bucket}:${sha256(clientIp(request.headers))}`, p_max: max, p_window_seconds: 600 });
  if (error) throw new Error(error.message);
  return data ? null : reply({ error: "Muitas tentativas. Aguarde alguns minutos." }, 429);
}

export const textFields = (form: FormData) =>
  Object.fromEntries([...form.entries()].filter((e): e is [string, string] => typeof e[1] === "string"));

/** Volta à página do link (tirada do Referer do próprio site) com a mensagem do bloqueio. */
export async function formRefusal(request: Request, page: "p" | "arte", blocked: Response) {
  const path = URL.parse(request.headers.get("referer") ?? "")?.pathname ?? "";
  if (!new RegExp(`^/${page}/[A-Za-z0-9_-]{32}$`).test(path)) return blocked;
  const { error } = (await blocked.json()) as { error: string };
  return new Response(null, { status: 303, headers: { Location: `${path}?erro=${encodeURIComponent(error)}` } });
}
