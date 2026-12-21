import { adminClient } from "@/lib/supabase/admin";
import { signUpload } from "@/modules/sales/direct-upload";
import { ALL_MIMES } from "@/modules/sales/files";
import { guard, reply, textFields } from "@/modules/site/public-request";
import { PUBLIC_UPLOAD_LIMIT } from "@/modules/site/submit";

/** Passo 1 do anexo do pedido de cotação: o navegador recebe um caminho e um token de uso único. */
export async function POST(request: Request) {
  const db = adminClient();
  const blocked = await guard(request, db, "quote-upload-ip", 10, 4096);
  if (blocked) return blocked;
  const fields = textFields(await request.formData());
  const { data: ws } = await db.from("workspaces").select("id").eq("slug", fields.slug ?? "").maybeSingle();
  if (!ws) return reply({ error: "Site não encontrado." }, 404);
  const signed = await signUpload(db, {
    workspaceId: ws.id, folder: "quote-requests", ownerId: crypto.randomUUID(), type: fields.type ?? "",
    size: Number(fields.size), maxBytes: PUBLIC_UPLOAD_LIMIT, allowed: ALL_MIMES,
  });
  return "error" in signed ? reply(signed, 400) : reply(signed);
}
