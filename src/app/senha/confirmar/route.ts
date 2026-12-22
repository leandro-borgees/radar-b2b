import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { appUrl } from "@/lib/env";
import { fail } from "@/lib/flash";
import { userClient } from "@/lib/supabase/server";
import { RECOVERY_COOKIE, RECOVERY_PATH, RECOVERY_SECONDS, sealRecovery } from "../recovery";

const INVALID = "Link inválido ou expirado. Peça um novo e abra-o no mesmo navegador em que fez o pedido.";

/** Retorno do e-mail de recuperação (fluxo PKCE). Os destinos são fixos: nada vem da URL. */
export async function GET(request: Request) {
  const code = new URL(request.url).searchParams.get("code");
  if (!code) return fail("/senha", INVALID);
  const supabase = await userClient();
  const { data, error } = await supabase.auth.exchangeCodeForSession(code);
  if (error || !data.user) return fail("/senha", INVALID);
  // O SDK devolve o tipo do fluxo que gerou o código, mas não o declara no tipo público.
  if ((data as { redirectType?: string | null }).redirectType !== "recovery") {
    await supabase.auth.signOut({ scope: "local" });
    return fail("/senha", INVALID);
  }
  (await cookies()).set(RECOVERY_COOKIE, sealRecovery(data.user.id), {
    httpOnly: true, sameSite: "lax", secure: appUrl().startsWith("https"), path: RECOVERY_PATH, maxAge: RECOVERY_SECONDS,
  });
  redirect("/senha/nova");
}
