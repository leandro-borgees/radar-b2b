import { createClient } from "@supabase/supabase-js";
import { env, supabaseUrl } from "@/lib/env";

/**
 * Ignora o RLS. Use só no servidor (worker, webhooks, páginas públicas) e
 * sempre filtrando por workspace_id resolvido no servidor.
 */
export function adminClient() {
  if (typeof window !== "undefined") throw new Error("adminClient não pode rodar no navegador");
  return createClient(supabaseUrl(), env("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
