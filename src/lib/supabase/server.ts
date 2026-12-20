import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { publishableKey, supabaseUrl } from "@/lib/env";

/** Cliente com a sessão do usuário: todas as consultas passam pelo RLS. */
export async function userClient() {
  const store = await cookies();
  return createServerClient(supabaseUrl(), publishableKey(), {
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list) => {
        try {
          for (const c of list) store.set(c.name, c.value, c.options);
        } catch {
          // Em Server Components a gravação é ignorada; o proxy renova a sessão.
        }
      },
    },
  });
}
