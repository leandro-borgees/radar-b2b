import { cookies } from "next/headers";
import { userClient } from "@/lib/supabase/server";
import { RECOVERY_COOKIE, validRecovery } from "./recovery";

/** Devolve o cliente e o usuário só quando a sessão atual veio da recuperação. */
export async function recoverySession() {
  const marker = (await cookies()).get(RECOVERY_COOKIE)?.value;
  if (!marker) return null;
  const supabase = await userClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user || !validRecovery(marker, user.id)) return null;
  return { supabase, user };
}
