import { notFound, redirect } from "next/navigation";
import { requireContext } from "@/lib/auth";
import { adminClient } from "@/lib/supabase/admin";

/**
 * Parceiro e produção não têm leitura no bucket privado. O RLS de art_versions
 * decide quem enxerga a linha; só depois o servidor assina a URL.
 */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const { supabase, workspace } = await requireContext(["owner", "commercial_manager", "sales", "production", "partner"]);
  const { data: art } = await supabase.from("art_versions").select("storage_path").eq("workspace_id", workspace.id).eq("id", (await params).id).maybeSingle();
  if (!art) notFound();
  const { data, error } = await adminClient().storage.from("private-files").createSignedUrl(art.storage_path, 120);
  if (error) throw new Error(error.message);
  redirect(data.signedUrl);
}
