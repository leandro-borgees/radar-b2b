import { notFound, redirect } from "next/navigation";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";

/** O RLS de creative_assets decide quem enxerga; só depois o servidor assina a URL. */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const { data: asset } = await supabase.from("creative_assets").select("storage_path").eq("workspace_id", workspace.id)
    .eq("id", (await params).id).eq("kind", "mockup").maybeSingle();
  if (!asset?.storage_path) notFound();
  const { data, error } = await adminClient().storage.from("private-files").createSignedUrl(asset.storage_path, 120);
  if (error) throw new Error(error.message);
  redirect(data.signedUrl);
}
