import Link from "next/link";
import { notFound } from "next/navigation";
import { buttonCls, Card, Field, Flash, inputCls, PageHeader } from "@/components/ui";
import { Trail } from "@/components/trail";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { nextStatuses, STATUS_LABEL, type Status } from "@/modules/production/flow";
import { changeStatus } from "../actions";

type Spec = { items?: { description: string; variant: string; engraving: string; quantity: number }[] };

export default async function Order({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { supabase, workspace, role } = await requireContext(["owner", "commercial_manager", "sales", "production", "finance", "partner"]);
  const { id } = await params;
  // Somente o que o fabricante precisa: nada de preço ou cliente.
  const [{ data: order }, { data: events }] = await Promise.all([
    supabase.from("production_orders").select("id,status,spec,quantity,due_on,delivery,instructions,art_version_id,quote_version_id")
      .eq("workspace_id", workspace.id).eq("id", id).maybeSingle(),
    supabase.from("production_events").select("id,status,note,occurred_at").eq("workspace_id", workspace.id).eq("order_id", id).order("occurred_at"),
  ]);
  if (!order) notFound();
  // Sem acesso à cotação (parceiro, produção), a RLS devolve vazio e o caminho não aparece.
  const version = (await supabase.from("quote_versions").select("quote_id").eq("workspace_id", workspace.id).eq("id", order.quote_version_id).maybeSingle()).data;
  const quote = version && (await supabase.from("quotes").select("opportunity_id").eq("workspace_id", workspace.id).eq("id", version.quote_id).maybeSingle()).data;
  const next = ["owner", "commercial_manager", "production", "partner"].includes(role) ? nextStatuses(order.status as Status, role === "partner") : [];
  return (
    <>
      <PageHeader title={STATUS_LABEL[order.status as Status]} hint={`${order.quantity} unidades, prazo ${date(order.due_on)}`} />
      <Flash params={await searchParams} />
      <Trail db={supabase} ws={workspace.id} role={role} opportunityId={quote?.opportunity_id} here={`/producao/${order.id}`} />
      <div className="grid gap-4">
        <Card title="Especificação">
          <ul className="space-y-1 text-sm">{(order.spec as Spec).items?.map((i, n) => <li key={n}>{i.quantity} × {i.description} {[i.variant, i.engraving].filter(Boolean).join(" · ")}</li>)}</ul>
          <p className="mt-2 text-sm">Entrega: {order.delivery ?? "—"}</p>
          {order.instructions && <p className="whitespace-pre-line text-sm">{order.instructions}</p>}
          {role !== "finance" && <Link className="mt-2 inline-block underline" href={`/artes/arquivo/${order.art_version_id}`} prefetch={false}>Abrir arte aprovada</Link>}
        </Card>
        {!!next.length && (
          <Card title="Atualizar andamento">
            <form action={changeStatus} className="flex flex-wrap items-end gap-2">
              <input type="hidden" name="id" value={order.id} />
              <Field label="Novo status"><select className={inputCls} name="status">{next.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}</select></Field>
              <Field label="Observação (obrigatória em retrabalho e cancelamento)"><input className={inputCls} name="note" /></Field>
              <button className={buttonCls}>Registrar</button>
            </form>
          </Card>
        )}
        <Card title="Histórico">
          <ol className="space-y-1 text-sm">{events?.map((e) => <li key={e.id}>{date(e.occurred_at, workspace.timezone)}: {STATUS_LABEL[e.status as Status] ?? e.status}{e.note && `. ${e.note}`}</li>)}</ol>
        </Card>
      </div>
    </>
  );
}
