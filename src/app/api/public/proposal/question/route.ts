import { z } from "zod";
import { adminClient } from "@/lib/supabase/admin";
import { askQuestion } from "@/modules/sales/proposal-question";
import { formRefusal, guard, reply, textFields } from "@/modules/site/public-request";

const schema = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{32}$/),
  name: z.string().trim().min(2).max(120),
  question: z.string().trim().min(3).max(1000),
});
const MESSAGES = {
  ok: "Dúvida enviada. Nossa equipe vai responder.", link_invalido: "Link expirado ou cancelado.",
  limite: "Muitas perguntas seguidas. Aguarde um pouco ou fale com o seu atendimento.",
};

export async function POST(request: Request) {
  const db = adminClient();
  const blocked = await guard(request, db, "proposal-question", 10);
  if (blocked) return formRefusal(request, "p", blocked);
  const parsed = schema.safeParse(textFields(await request.formData()));
  if (!parsed.success) return reply({ error: "Dados inválidos." }, 400);
  const result = await askQuestion(db, parsed.data);
  const key = result === "ok" ? "ok" : "erro";
  return new Response(null, { status: 303, headers: { Location: `/p/${parsed.data.token}?${key}=${encodeURIComponent(MESSAGES[result])}` } });
}
