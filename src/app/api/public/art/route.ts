import { z } from "zod";
import { sha256 } from "@/lib/crypto";
import { adminClient } from "@/lib/supabase/admin";
import { formRefusal, guard, reply, textFields } from "@/modules/site/public-request";

const schema = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{32}$/),
  decision: z.enum(["approved", "changes_requested"]),
  name: z.string().trim().min(2).max(120),
  comment: z.string().trim().max(1000).default(""),
});

export async function POST(request: Request) {
  const db = adminClient();
  const blocked = await guard(request, db, "art", 15);
  if (blocked) return formRefusal(request, "arte", blocked);
  const parsed = schema.safeParse(textFields(await request.formData()));
  if (!parsed.success) return reply({ error: "Dados inválidos." }, 400);
  const { token, decision, name, comment } = parsed.data;
  const back = (key: "ok" | "erro", msg: string) =>
    new Response(null, { status: 303, headers: { Location: `/arte/${token}?${key}=${encodeURIComponent(msg)}` } });
  if (decision === "changes_requested" && !comment) return back("erro", "Descreva o ajuste desejado.");
  const now = new Date().toISOString();
  // Atualização condicional: só a versão ainda pendente e com link válido muda.
  const { data, error } = await db.from("art_versions")
    .update({ status: decision, decided_by_name: name, decided_at: now, comment: comment || null })
    .eq("token_hash", sha256(token)).eq("status", "pending").gt("token_expires_at", now)
    .select("id,workspace_id");
  if (error) throw new Error(error.message);
  if (!data.length) return back("erro", "Este link não aceita mais respostas.");
  await db.from("audit_log").insert({ workspace_id: data[0].workspace_id, action: decision, entity: "art_versions", entity_id: data[0].id, detail: { nome: name } });
  return back("ok", "Resposta registrada. Obrigado!");
}
