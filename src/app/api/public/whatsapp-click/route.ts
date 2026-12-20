import { adminClient } from "@/lib/supabase/admin";
import { guard, reply, textFields } from "@/modules/site/public-request";

/** Registra o clique. Não significa mensagem enviada nem conversa iniciada. */
export async function POST(request: Request) {
  const db = adminClient();
  const blocked = await guard(request, db, "wa-click", 30);
  if (blocked) return blocked;
  const { ref = "" } = textFields(await request.formData());
  if (!/^[a-f0-9]{32}$/.test(ref)) return reply({ error: "Referência inválida." }, 400);
  await db.from("quote_requests").update({ whatsapp_clicked_at: new Date().toISOString() })
    .eq("public_ref", ref).is("whatsapp_clicked_at", null);
  return reply({ ok: true });
}
