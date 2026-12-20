import { adminClient } from "@/lib/supabase/admin";
import { MB } from "@/modules/sales/files";
import { guard, reply, textFields } from "@/modules/site/public-request";
import { PUBLIC_UPLOAD_LIMIT, submitQuote } from "@/modules/site/submit";

export async function POST(request: Request) {
  const db = adminClient();
  const blocked = await guard(request, db, "quote-ip", 10, PUBLIC_UPLOAD_LIMIT + MB);
  if (blocked) return blocked;
  const form = await request.formData();
  const fields = textFields(form);
  // Honeypot: campo invisível que só robôs preenchem.
  if (fields.website) return reply({ error: "Não foi possível enviar." }, 400);
  const file = form.get("attachment");
  const result = await submitQuote(db, fields, file instanceof File ? file : null);
  return "error" in result ? reply({ error: result.error }, result.status) : reply(result);
}
