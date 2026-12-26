import { requireContext } from "@/lib/auth";
import { adminClient } from "@/lib/supabase/admin";
import { uuid } from "@/modules/crm/schemas";
import { audit } from "@/modules/crm/server";
import { exportSubject } from "@/modules/privacy/service";

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireContext(["owner"]);
  const id = uuid.safeParse((await params).id);
  if (!id.success) return new Response("Não encontrado", { status: 404 });
  const data = await exportSubject(adminClient(), ctx.workspace.id, id.data);
  await audit(ctx, "privacy_export", "contacts", id.data);
  return new Response(JSON.stringify(data, null, 2), {
    headers: {
      "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
      "content-disposition": `attachment; filename="titular-${id.data.slice(0, 8)}.json"`,
    },
  });
}
