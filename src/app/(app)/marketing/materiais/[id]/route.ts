import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";
import { renderPdf } from "@/modules/materials/pdf";
import type { MaterialContent } from "@/modules/materials/templates";

/** PDF de qualquer versão, para revisão antes de publicar. Sessão e RLS valem. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { supabase, workspace } = await requireContext([...COMMERCIAL, "media"]);
  const { id } = await params;
  const { data } = await supabase.from("materials").select("slug,version,content").eq("workspace_id", workspace.id).eq("id", id).maybeSingle();
  if (!data) return new Response("Material não encontrado.", { status: 404 });
  return new Response(Buffer.from(renderPdf(data.content as MaterialContent, { links: true })), {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${data.slug}-v${data.version}.pdf"`, "Cache-Control": "no-store" },
  });
}
