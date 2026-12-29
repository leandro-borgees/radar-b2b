"use server";
import { cookies, headers } from "next/headers";
import { sha256 } from "@/lib/crypto";
import { appUrl } from "@/lib/env";
import { done, fail } from "@/lib/flash";
import { adminClient } from "@/lib/supabase/admin";
import { userClient } from "@/lib/supabase/server";
import { emailSchema, passwordSchema, RECOVERY_COOKIE, RECOVERY_PATH } from "./recovery";
import { recoverySession } from "./session";

const clientIp = (headers: Headers) =>
  headers.get("x-forwarded-for")?.split(",")[0].trim() || headers.get("x-real-ip") || "desconhecido";

const SENT = "Se houver uma conta com esse e-mail, enviamos um link para criar uma nova senha. Abra o link neste mesmo navegador.";
const TOO_MANY = "Muitas tentativas. Aguarde alguns minutos.";
/** Piso de duração: reduz a diferença de tempo entre conta existente e inexistente. */
const MIN_MS = 1500;

async function allowed(bucket: string, max: number) {
  const { data } = await adminClient().rpc("hit_rate_limit", { p_bucket: bucket, p_max: max, p_window_seconds: 900 });
  return data === true;
}

export async function requestReset(form: FormData) {
  const email = emailSchema.safeParse(form.get("email"));
  if (!email.success) return fail("/senha", "E-mail inválido.");
  if (!(await allowed(`pwreset-ip:${sha256(clientIp(await headers()))}`, 10))
    || !(await allowed(`pwreset:${sha256(email.data)}`, 3))) fail("/senha", TOO_MANY);

  const send = async () => {
    try {
      const { error } = await (await userClient()).auth.resetPasswordForEmail(email.data, {
        redirectTo: `${appUrl().replace(/\/$/, "")}/senha/confirmar`,
      });
      // O erro nunca chega à tela: o limite de envio do Supabase só ocorre para contas reais.
      if (error) console.error("Recuperação de senha:", error.code ?? error.status);
    } catch {
      console.error("Recuperação de senha: falha ao chamar o Supabase.");
    }
  };
  await Promise.all([send(), new Promise((resolve) => setTimeout(resolve, MIN_MS))]);
  done("/senha", SENT);
}

export async function setPassword(form: FormData) {
  const session = await recoverySession();
  if (!session) return fail("/senha", "O link de recuperação expirou. Peça um novo.");
  if (!(await allowed(`pwset:${session.user.id}`, 10))) fail("/senha/nova", TOO_MANY);
  const input = passwordSchema.safeParse(Object.fromEntries(form));
  if (!input.success) return fail("/senha/nova", input.error.issues[0].message);

  const { error } = await session.supabase.auth.updateUser({ password: input.data.password });
  if (error) {
    fail("/senha/nova", error.code === "same_password" ? "Escolha uma senha diferente da atual."
      : error.code === "weak_password" ? "Senha fraca. Use uma senha mais longa e difícil de adivinhar."
      : "Não foi possível alterar a senha. Tente novamente.");
  }
  (await cookies()).delete({ name: RECOVERY_COOKIE, path: RECOVERY_PATH });
  // Encerra todas as sessões: quem conhecia a senha antiga perde o acesso.
  await session.supabase.auth.signOut();
  done("/login", "Senha alterada. Entre com a nova senha.");
}
