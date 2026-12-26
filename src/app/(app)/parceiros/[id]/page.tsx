import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { commercialMembers } from "@/modules/crm/server";
import { history, KINDS, POTENTIALS, REVIEW_PREFIX, STATUSES } from "@/modules/partnerships/rules";
import { addReferral, approveCommission, confirmSource, savePartner } from "../actions";

export default async function Parceiro({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; erro?: string }>;
}) {
  const { supabase, workspace, role } = await requireContext(COMMERCIAL);
  const { id } = await params;
  const sp = await searchParams;
  const { data: p } = await supabase.from("partnerships").select("*").eq("workspace_id", workspace.id).eq("id", id).maybeSingle();
  if (!p) notFound();
  const [members, referrals, recent, won] = await Promise.all([
    commercialMembers(workspace.id),
    supabase.from("partnership_referrals").select("id,opportunity_id,note,created_at").eq("workspace_id", workspace.id).eq("partnership_id", id).order("created_at", { ascending: false }),
    supabase.from("opportunities").select("id,title").eq("workspace_id", workspace.id).order("created_at", { ascending: false }).limit(100),
    p.company_id
      ? supabase.from("opportunities").select("id").eq("workspace_id", workspace.id).eq("company_id", p.company_id).not("won_at", "is", null).limit(1)
      : Promise.resolve({ data: [] }),
  ]);
  // Pedidos associados: oportunidade -> cotação -> versão -> ordem de produção.
  const oppIds = (referrals.data ?? []).map((r) => r.opportunity_id);
  // Lista vazia em `.in()` só devolve zero linhas.
  const opps = await supabase.from("opportunities").select("id,title,won_at").eq("workspace_id", workspace.id).in("id", oppIds);
  const quotes = await supabase.from("quotes").select("id,opportunity_id").eq("workspace_id", workspace.id).in("opportunity_id", oppIds);
  const versions = await supabase.from("quote_versions").select("id,quote_id").eq("workspace_id", workspace.id).in("quote_id", (quotes.data ?? []).map((q) => q.id));
  const orders = await supabase.from("production_orders").select("id,quote_version_id,status,quantity").eq("workspace_id", workspace.id).in("quote_version_id", (versions.data ?? []).map((v) => v.id));
  const ordersOf = (opportunity: string) => (orders.data ?? []).filter((o) => versions.data?.some((v) =>
    v.id === o.quote_version_id && quotes.data?.some((q) => q.id === v.quote_id && q.opportunity_id === opportunity)));
  const hidden = <input type="hidden" name="id" value={p.id} />;

  return (
    <>
      <PageHeader title={p.name} hint={KINDS[p.kind as keyof typeof KINDS]}><Link className={ghostCls} href="/parceiros">Voltar</Link></PageHeader>
      <Flash params={sp} />
      {Boolean(won.data?.length) && <p className="mb-4 rounded-md bg-amber-50 p-3 text-sm">Esta empresa já comprou como cliente: avalie conflito antes de propor comissão.</p>}
      {p.evidence?.startsWith(REVIEW_PREFIX) && (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-md bg-amber-50 p-3 text-sm">
          <span>Encontrado por pesquisa: confira a fonte antes de qualquer contato.</span>
          {p.evidence_url && <a className="underline" href={p.evidence_url} target="_blank" rel="noreferrer">Abrir fonte</a>}
          <form action={confirmSource}>{hidden}<button className={ghostCls}>Conferi a fonte</button></form>
        </div>
      )}
      <div className="grid gap-4">
        <Card title="Relacionamento">
          <form action={savePartner} className="grid gap-3 sm:grid-cols-2">{hidden}
            <Field label="Situação"><select className={inputCls} name="status" defaultValue={p.status}>{Object.entries(STATUSES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
            <Field label="Potencial"><select className={inputCls} name="potential" defaultValue={p.potential}>{Object.entries(POTENTIALS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
            <Field label="Compra recorrente"><select className={inputCls} name="recurring" defaultValue={p.recurring === null ? "" : p.recurring ? "yes" : "no"}>
              <option value="">não informado</option><option value="yes">Sim</option><option value="no">Não</option></select></Field>
            <Field label="Responsável"><select className={inputCls} name="owner_id" defaultValue={p.owner_id ?? ""}>
              <option value="">Sem responsável</option>{members.map((m) => <option key={m.userId} value={m.userId}>{m.email}</option>)}</select></Field>
            <Field label="Área / região"><input className={inputCls} name="area" defaultValue={p.area ?? ""} /></Field>
            <Field label="Comissão proposta (%)"><input className={inputCls} name="commission" inputMode="decimal" defaultValue={p.commission_bps == null ? "" : p.commission_bps / 100} /></Field>
            <Field label="Próxima ação"><input className={inputCls} name="next_action" defaultValue={p.next_action ?? ""} /></Field>
            <Field label="Data"><input className={inputCls} type="date" name="next_action_at"
              defaultValue={p.next_action_at ? new Intl.DateTimeFormat("en-CA", { timeZone: workspace.timezone }).format(new Date(p.next_action_at)) : ""} /></Field>
            <Field label="Proposta de parceria"><textarea className={inputCls} name="proposal" rows={3} defaultValue={p.proposal ?? ""} /></Field>
            <Field label="Condições negociadas"><textarea className={inputCls} name="terms" rows={3} defaultValue={p.terms ?? ""} /></Field>
            <Field label="Evidência"><input className={inputCls} name="evidence" defaultValue={p.evidence ?? ""} /></Field>
            <Field label="Link da evidência"><input className={inputCls} name="evidence_url" type="url" defaultValue={p.evidence_url ?? ""} /></Field>
            <div className="sm:col-span-2"><Field label="Anotação para o histórico"><input className={inputCls} name="note" /></Field></div>
            <div><button className={buttonCls}>Salvar</button></div>
          </form>
        </Card>
        <Card title="Comissão">
          {p.commission_bps == null ? <p className="text-sm">Nenhuma comissão proposta.</p> : p.commission_approved_by
            ? <p className="text-sm"><Badge tone="good">Aprovada</Badge> {p.commission_bps / 100}%</p>
            : <><p className="text-sm"><Badge tone="warn">Aguardando o proprietário</Badge> {p.commission_bps / 100}%</p>
              {role === "owner" && <form action={approveCommission} className="mt-2">{hidden}<input type="hidden" name="bps" value={p.commission_bps} />
                <button className={buttonCls}>Aprovar {p.commission_bps / 100}%</button></form>}</>}
        </Card>
        <Card title="Indicações e pedidos">
          {!opps.data?.length ? <Empty>Nenhuma indicação.</Empty> : (
            <ul className="space-y-2 text-sm">{(referrals.data ?? []).map((r) => {
              const o = opps.data?.find((x) => x.id === r.opportunity_id);
              return o && (
                <li key={r.id}><Link className="underline" href={`/funil/${o.id}`}>{o.title}</Link> {o.won_at && <Badge tone="good">Ganha</Badge>}
                  <span className="block text-xs text-stone-500">{date(r.created_at, workspace.timezone)}{r.note ? ` · ${r.note}` : ""} ·{" "}
                    {ordersOf(o.id).length ? ordersOf(o.id).map((x) => `pedido de ${x.quantity} un. (${x.status})`).join(", ") : "sem pedido visível"}</span></li>
              );
            })}</ul>
          )}
          {Boolean(recent.data?.length) && (
            <form action={addReferral} className="mt-3 grid gap-2 sm:grid-cols-3">{hidden}
              <select className={inputCls} name="opportunity_id" aria-label="Oportunidade indicada" required>
                <option value="">Oportunidade indicada</option>{recent.data!.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
              </select>
              <input className={inputCls} name="note" placeholder="Observação" aria-label="Observação da indicação" />
              <button className={ghostCls}>Registrar indicação</button>
            </form>
          )}
        </Card>
        <Card title="Histórico">
          <ul className="text-sm">{history(p.history).slice().reverse().map((h, n) => (
            <li key={n}>{date(h.at, workspace.timezone)} · {h.by}: {h.text}</li>
          ))}</ul>
        </Card>
      </div>
    </>
  );
}
