import { Empty, ghostCls, inputCls, PageHeader, Pagination, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { workspaceMembers } from "@/modules/crm/server";
import { PAGE_SIZE, pageNumber, searchTerm } from "@/modules/crm/util";
import { Back } from "../back";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { supabase, workspace } = await requireContext(["owner"]);
  const sp = await searchParams;
  const page = pageNumber(sp.p), term = searchTerm(sp.q);
  let query = supabase.from("audit_log").select("id,actor_id,action,entity,entity_id,detail,created_at").eq("workspace_id", workspace.id)
    .order("created_at", { ascending: false }).order("id", { ascending: false }).range((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  if (term) query = query.or(`action.ilike.%${term}%,entity.ilike.%${term}%`);
  const [{ data, error }, members] = await Promise.all([query, workspaceMembers(workspace.id)]);
  return (
    <>
      <PageHeader title="Auditoria"><Back /></PageHeader>
      <form className="mb-4 flex gap-2">
        <input className={inputCls + " sm:max-w-xs"} name="q" defaultValue={sp.q} placeholder="Ação ou registro" aria-label="Buscar" />
        <button className={ghostCls}>Filtrar</button>
      </form>
      {error ? <Empty>Não foi possível carregar a auditoria.</Empty> : !data.length ? <Empty>Nenhum registro.</Empty> : (
        <Table head={["Quando", "Quem", "Ação", "Registro", "Detalhe"]}>
          {data.slice(0, PAGE_SIZE).map((a) => (
            <tr key={a.id}><td className="whitespace-nowrap">{date(a.created_at, workspace.timezone)}</td>
              <td>{members.find((m) => m.userId === a.actor_id)?.email ?? "Sistema"}</td>
              <td>{a.action}</td><td>{a.entity} {a.entity_id?.slice(0, 8)}</td>
              <td className="max-w-xs break-words text-xs">{Object.entries(a.detail ?? {}).length
                ? Object.entries(a.detail ?? {}).map(([k, v]) => `${k.replace(/_/g, " ")}: ${typeof v === "object" && v !== null ? JSON.stringify(v) : String(v)}`).join("; ")
                : "—"}</td></tr>
          ))}
        </Table>
      )}
      <Pagination page={page} hasNext={(data?.length ?? 0) > PAGE_SIZE} base={`/configuracoes/auditoria?${new URLSearchParams({ q: sp.q ?? "" })}`} />
    </>
  );
}
