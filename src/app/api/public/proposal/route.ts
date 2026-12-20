import { z } from "zod";
import { sha256 } from "@/lib/crypto";
import { adminClient } from "@/lib/supabase/admin";
import { formRefusal, guard, reply, textFields } from "@/modules/site/public-request";

const schema = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{32}$/),
  version: z.string().uuid(),
  decision: z.enum(["approved", "changes_requested"]),
  name: z.string().trim().min(2).max(120),
  comment: z.string().trim().max(1000).default(""),
});
const MESSAGES: Record<string, string> = {
  ok: "Resposta registrada. Obrigado!", ja_registrado: "A aprovação já estava registrada.",
  link_invalido: "Link expirado ou cancelado.", versao_invalida: "Versão inválida.",
  versao_superada: "Esta versão já não é a vigente. Confira a atual abaixo.", proposta_expirada: "A validade da proposta terminou.",
};

export async function POST(request: Request) {
  const db = adminClient();
  const blocked = await guard(request, db, "proposal", 15);
  if (blocked) return formRefusal(request, "p", blocked);
  const parsed = schema.safeParse(textFields(await request.formData()));
  if (!parsed.success) return reply({ error: "Dados inválidos." }, 400);
  const { token, version, decision, name, comment } = parsed.data;
  const back = (key: "ok" | "erro", msg: string) =>
    new Response(null, { status: 303, headers: { Location: `/p/${token}?${key}=${encodeURIComponent(msg)}` } });
  if (decision === "changes_requested" && !comment) return back("erro", "Descreva o ajuste desejado.");
  const { data, error } = await db.rpc("respond_proposal",
    { p_token_hash: sha256(token), p_version: version, p_decision: decision, p_name: name, p_comment: comment || null });
  if (error) throw new Error(error.message);
  return back(data === "ok" || data === "ja_registrado" ? "ok" : "erro", MESSAGES[data as string] ?? "Não foi possível registrar.");
}
