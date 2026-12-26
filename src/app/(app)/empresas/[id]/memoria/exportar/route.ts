import { requireContext } from "@/lib/auth";
import { today } from "@/lib/format";
import { loadMemory } from "@/modules/companies/memory";
import { uuid } from "@/modules/crm/schemas";

/** Exportação da memória de uma empresa: só a gestão. Lê com a sessão do usuário (RLS vale). */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const { supabase, workspace } = await requireContext(["owner", "commercial_manager"]);
  const id = uuid.safeParse((await params).id);
  const memory = id.success ? await loadMemory(supabase, workspace.id, id.data, today(workspace.timezone)) : null;
  if (!memory) return new Response("Não encontrado", { status: 404 });
  const { company, facts, summary, timeline, realizedCents, estimatedCents } = memory;
  return new Response(JSON.stringify({ company, summary, realizedCents, estimatedCents, facts, timeline }, null, 2), {
    headers: {
      "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
      "content-disposition": `attachment; filename="memoria-${company.id}.json"`,
    },
  });
}
