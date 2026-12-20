import Link from "next/link";
import { Badge, Empty, Flash, ghostCls, inputCls, PageHeader, Pagination, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { STATUS_LABEL, type Status } from "@/modules/production/flow";
import { likeTerm, PAGE_SIZE, pageOf } from "@/modules/sales/db";

export default async function Production({ searchParams }: { searchParams: Promise<{ q?: string; estado?: string; p?: string; ok?: string; erro?: string }> }) {
  const { supabase, workspace } = await requireContext(["owner", "commercial_manager", "sales", "production", "finance", "partner"]);
  const sp = await searchParams;
  const page = pageOf(sp.p);
  let query = supabase.from("production_orders").select("id,status,quantity,due_on,delivery,spec").eq("workspace_id", workspace.id)
    .order("due_on", { ascending: true, nullsFirst: false }).range((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  if (sp.estado) query = query.eq("status", sp.estado);
  if (sp.q) query = query.ilike("delivery", likeTerm(sp.q));
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (
    <>
      <PageHeader title="Produção" />
      <Flash params={sp} />
      <form className="mb-4 flex flex-wrap gap-2">
        <input className={`${inputCls} max-w-xs`} name="q" defaultValue={sp.q} placeholder="Buscar pela entrega" aria-label="Buscar" />
        <select className={`${inputCls} max-w-xs`} name="estado" defaultValue={sp.estado} aria-label="Status">
          <option value="">Todos</option>{Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <button className={ghostCls}>Filtrar</button>
      </form>
      {!data?.length ? <Empty>Nenhuma ordem de produção.</Empty> : (
        <Table head={["Ordem", "Quantidade", "Prazo", "Entrega", "Status"]}>
          {data.slice(0, PAGE_SIZE).map((o) => (
            <tr key={o.id}>
              <td><Link className="underline" href={`/producao/${o.id}`}>{(o.spec as { items?: { description: string }[] }).items?.[0]?.description ?? "Ordem"}</Link></td>
              <td>{o.quantity}</td><td>{date(o.due_on)}</td><td>{o.delivery ?? "—"}</td>
              <td><Badge tone={o.status === "delivered" ? "good" : o.status === "rework" ? "warn" : "neutral"}>{STATUS_LABEL[o.status as Status]}</Badge></td>
            </tr>
          ))}
        </Table>
      )}
      <Pagination page={page} hasNext={(data?.length ?? 0) > PAGE_SIZE} base={`/producao?q=${encodeURIComponent(sp.q ?? "")}&estado=${encodeURIComponent(sp.estado ?? "")}`} />
    </>
  );
}
