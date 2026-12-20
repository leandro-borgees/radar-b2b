import { redirect } from "next/navigation";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";
import { uuid } from "@/modules/crm/schemas";

export async function GET(_: Request, { params }: { params: Promise<{ id: string; anexoId: string }> }) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const p = await params;
  const id = uuid.safeParse(p.id), anexo = uuid.safeParse(p.anexoId);
  const missing = () => new Response("Anexo não encontrado.", { status: 404 });
  if (!id.success || !anexo.success) return missing();
  const { data } = await supabase.from("attachments").select("storage_path,file_name")
    .eq("workspace_id", workspace.id).eq("opportunity_id", id.data).eq("id", anexo.data).maybeSingle();
  if (!data) return missing();
  const signed = await supabase.storage.from("private-files").createSignedUrl(data.storage_path, 60, { download: data.file_name });
  if (!signed.data) return missing();
  redirect(signed.data.signedUrl);
}
