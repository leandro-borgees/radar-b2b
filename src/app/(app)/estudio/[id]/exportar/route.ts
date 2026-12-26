import { redirect } from "next/navigation";
import { requireContext } from "@/lib/auth";
import { fail } from "@/lib/flash";
import { adminClient } from "@/lib/supabase/admin";
import { kindOf } from "@/modules/studio/rules";
import { markExported } from "@/modules/studio/service";

const ROLES = ["owner", "commercial_manager", "media", "sales"] as const;

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const { supabase, workspace } = await requireContext(ROLES);
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) return new Response("Material não encontrado.", { status: 404 });
  const res = await markExported(supabase, workspace.id, id, { admin: adminClient() });
  if ("error" in res) return fail(`/estudio/${id}`, res.error!);
  const a = res.asset!;
  const name = `${kindOf(a)}-v${a.version}`;
  if (a.storage_path) {
    const signed = await adminClient().storage.from("private-files")
      .createSignedUrl(a.storage_path, 120, { download: `${name}.${a.storage_path.split(".").pop()}` });
    if (!signed.data) return new Response("Arquivo indisponível.", { status: 404 });
    redirect(signed.data.signedUrl);
  }
  return new Response(a.body ?? "", {
    headers: { "Content-Type": "text/plain; charset=utf-8", "Content-Disposition": `attachment; filename="${name}.txt"` },
  });
}
