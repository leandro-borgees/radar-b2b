import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, buttonCls, Card, Empty, Flash, ghostCls, PageHeader, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { brl, date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import { startSequenceFn } from "@/modules/reactivation/automation";
import { baseDraft, buildQueue, REASON_LABEL } from "@/modules/reactivation/queue";
import { describeItem, loadOrders } from "@/modules/reactivation/service";
import { duplicate, startAutomation } from "../actions";
import { DraftEditor } from "../forms";

const STATUS: Record<string, string> = { published: "Publicada", superseded: "Superada", approved: "Aprovada", changes_requested: "Ajuste pedido" };

export default async function Page({ params, searchParams }:
  { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const [{ id }, flash] = [await params, await searchParams];
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const orders = await loadOrders(supabase, workspace.id, id);
  const item = buildQueue(orders)[0];
  if (!item) notFound();
  const info = await describeItem(supabase, adminClient(), workspace.id, item);
  const { data: draft } = await supabase.from("reactivation_drafts").select("body")
    .eq("workspace_id", workspace.id).eq("company_id", id).maybeSingle();

  const { data: opps } = await supabase.from("opportunities").select("id").eq("workspace_id", workspace.id).eq("company_id", id).limit(100);
  const { data: quotes } = await supabase.from("quotes").select("id,number").eq("workspace_id", workspace.id)
    .in("opportunity_id", (opps ?? []).map((o) => o.id));
  const { data: versions } = await supabase.from("quote_versions").select("id,quote_id,version,status,total_cents,items")
    .eq("workspace_id", workspace.id).in("quote_id", (quotes ?? []).map((q) => q.id)).neq("status", "draft")
    .order("created_at", { ascending: false }).limit(10);
  const { data: unavailable } = await supabase.from("products").select("id,name").eq("workspace_id", workspace.id).eq("available", false);
  const gone = (items: unknown) => (unavailable ?? []).filter((p) => JSON.stringify(items).includes(p.id)).map((p) => p.name);

  const context = `Cliente já comprou. Contato: ${info.contact?.name?.split(" ")[0] ?? "não informado"}. ` +
    `Operação: ${workspace.name}. ${item.reason}. Escreva uma mensagem de retomada.`;
  return (
    <>
      <PageHeader title={info.companyName} hint={`${REASON_LABEL[item.kind]}: ${item.reason}. Abordar em ${date(item.suggestedOn)}.`}>
        <Link className={ghostCls} href="/reativacao">Voltar</Link>
      </PageHeader>
      <Flash params={flash} />
      <div className="space-y-4">
        <Card title="Rascunho da mensagem">
          <p className="mb-2"><Badge tone={info.automation ? "good" : info.manual ? "warn" : "bad"}>{info.why ?? "Automação permitida"}</Badge></p>
          {info.manual ? (
            <DraftEditor companyId={id} context={context}
              initial={(draft?.body as string) ?? baseDraft(info.contact?.name ?? null, workspace.name, item)} />
          ) : <p className="text-sm text-stone-600">Abordagem bloqueada para este cliente.</p>}
          {info.automation && (
            <form action={startAutomation} className="mt-3">
              <input type="hidden" name="company" value={id} />
              <button className={buttonCls} disabled={!startSequenceFn}>Iniciar sequência de reativação</button>
              <p className="text-xs text-stone-600">{startSequenceFn
                ? "Usa o modelo aprovado da automação, não o rascunho acima." : "Automação ainda não integrada."}</p>
            </form>
          )}
        </Card>
        <Card title="Cotações anteriores">
          {!versions?.length ? <Empty>Nenhuma cotação publicada no sistema para este cliente.</Empty> : (
            <Table head={["Cotação", "Situação", "Total", ""]}>
              {versions.map((v) => (
                <tr key={v.id}>
                  <td>nº {quotes?.find((q) => q.id === v.quote_id)?.number} v{v.version}
                    {gone(v.items).length > 0 && <><br /><Badge tone="bad">Indisponível: {gone(v.items).join(", ")}</Badge></>}</td>
                  <td>{STATUS[v.status as string]}</td>
                  <td>{brl(Number(v.total_cents))}</td>
                  <td>{info.manual && (
                    <form action={duplicate}>
                      <input type="hidden" name="company" value={id} /><input type="hidden" name="version" value={v.id} />
                      <button className={ghostCls}>Duplicar em rascunho</button>
                    </form>)}</td>
                </tr>
              ))}
            </Table>
          )}
          <p className="mt-2 text-xs text-stone-600">A cópia vira uma nova cotação em rascunho: confira preço, custos, estoque, prazo e validade.</p>
        </Card>
        <Card title={`Pedidos anteriores (${orders.length})`}>
          <Table head={["Data", "Item", "Qtd.", "Evento", "Arte"]}>
            {orders.slice(-50).reverse().map((o) => (
              <tr key={o.external_key}><td>{date(o.ordered_on)}</td><td>{o.item}</td><td>{o.quantity ?? "—"}</td>
                <td>{o.event_name ?? "—"}</td><td>{o.art_reference ?? "—"}</td></tr>
            ))}
          </Table>
        </Card>
      </div>
    </>
  );
}
