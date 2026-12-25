"use server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { WORKSPACE_COOKIE } from "@/lib/auth";
import { fail } from "@/lib/flash";
import { userClient } from "@/lib/supabase/server";

export async function signIn(form: FormData) {
  const supabase = await userClient();
  const { error } = await supabase.auth.signInWithPassword({
    email: String(form.get("email") ?? ""), password: String(form.get("password") ?? ""),
  });
  if (error) fail("/login", "E-mail ou senha inválidos.");
  redirect("/operacoes");
}
export async function signOut() {
  await (await userClient()).auth.signOut();
  redirect("/login");
}
export async function switchWorkspace(form: FormData) {
  (await cookies()).set(WORKSPACE_COOKIE, String(form.get("workspace")), { httpOnly: true, sameSite: "lax", path: "/" });
  redirect("/inicio");
}
