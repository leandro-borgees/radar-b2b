import { z } from "zod";
import { decrypt, encrypt } from "@/lib/crypto";

/** Marca que prova que a sessão veio do link de recuperação. Cifrada: o navegador não forja. */
export const RECOVERY_COOKIE = "pw_recovery";
export const RECOVERY_PATH = "/senha";
export const RECOVERY_SECONDS = 15 * 60;

export const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email("E-mail inválido."));

export const passwordSchema = z.object({
  password: z.string().min(8, "A senha precisa de ao menos 8 caracteres.").max(72, "A senha pode ter no máximo 72 caracteres."),
  confirm: z.string(),
}).refine((v) => v.password === v.confirm, { message: "As senhas não conferem." });

export const sealRecovery = (userId: string, now = Date.now()) =>
  encrypt(JSON.stringify({ uid: userId, exp: now + RECOVERY_SECONDS * 1000 }));

export function validRecovery(value: string | undefined, userId: string, now = Date.now()) {
  if (!value) return false;
  try {
    const { uid, exp } = JSON.parse(decrypt(value));
    return uid === userId && typeof exp === "number" && exp > now;
  } catch {
    return false;
  }
}
