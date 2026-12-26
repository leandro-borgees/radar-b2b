import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";
import { getMeeting } from "@/modules/meetings/service";

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const m = await getMeeting(supabase, workspace.id, (await params).id);
  if (!m || m.status === "revoked") return new Response("Não encontrado", { status: 404 });
  return new Response(JSON.stringify(m, null, 2), {
    headers: {
      "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
      "content-disposition": `attachment; filename="reuniao-${m.id}.json"`,
    },
  });
}
