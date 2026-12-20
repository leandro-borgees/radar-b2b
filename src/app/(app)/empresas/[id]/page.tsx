import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, buttonCls, Card, Empty, Flash, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";
import { CompanyFields, ContactFields, OpportunityForm } from "@/modules/crm/forms";
import { uuid } from "@/modules/crm/schemas";
import { isProtected } from "@/modules/crm/service";
import { PERMISSION_LABEL, type Permission } from "@/modules/crm/util";
import { createContact, newOpportunity, updateCompany } from "../actions";

export default async function Page({ params, searchParams }:
  { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { supabase, workspace, role } = await requireContext(COMMERCIAL);
  const id = uuid.safeParse((await params).id);
  if (!id.success) notFound();
  const [{ data: c }, { data: contacts }, { data: opps }] = await Promise.all([
    supabase.from("companies").select("id,name,document,domain,city,state,aliases").eq("workspace_id", workspace.id).eq("id", id.data).maybeSingle(),
    supabase.from("contacts").select("id,name,job_title,whatsapp_permission").eq("workspace_id", workspace.id).eq("company_id", id.data).order("name").limit(200),
    supabase.from("opportunities").select("id,title,funnel_stages(name)").eq("workspace_id", workspace.id).eq("company_id", id.data).order("created_at", { ascending: false }).limit(50),
  ]);
  if (!c) notFound();
  const protectedAccount = await isProtected(supabase, workspace.id, c.id);
  return (
    <>
      <PageHeader title={c.name} hint={[c.city, c.state].filter(Boolean).join("/")}>
        {protectedAccount && <Badge tone="warn">Conta protegida: prospecção bloqueada</Badge>}
      </PageHeader>
      <Flash params={await searchParams} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Contatos">
          {!contacts?.length ? <Empty>Nenhum contato.</Empty> : (
            <ul className="space-y-2 text-sm">{contacts.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-2">
                <Link className="underline" href={`/empresas/contatos/${p.id}`}>{p.name}</Link>
                <span className="text-stone-600">{p.job_title}</span>
                <Badge tone={p.whatsapp_permission === "opted_out" ? "bad" : "neutral"}>{PERMISSION_LABEL[p.whatsapp_permission as Permission]}</Badge>
              </li>))}</ul>
          )}
          <details className="mt-4"><summary className="cursor-pointer text-sm font-medium">Novo contato</summary>
            <form action={createContact} className="mt-3 grid gap-3">
              <input type="hidden" name="company_id" value={c.id} /><ContactFields />
              <button className={buttonCls}>Cadastrar contato</button>
            </form>
          </details>
        </Card>
        <Card title="Oportunidades">
          {!opps?.length ? <Empty>Nenhuma oportunidade.</Empty> : (
            <ul className="space-y-2 text-sm">{opps.map((o) => (
              <li key={o.id}><Link className="underline" href={`/funil/${o.id}`}>{o.title}</Link>{" "}
                <Badge>{(o.funnel_stages as unknown as { name: string } | null)?.name}</Badge></li>))}</ul>
          )}
          <details className="mt-4"><summary className="cursor-pointer text-sm font-medium">Nova oportunidade</summary>
            <div className="mt-3"><OpportunityForm action={newOpportunity} companyId={c.id} contacts={contacts ?? []} /></div>
          </details>
        </Card>
        <Card title="Dados da empresa">
          {protectedAccount && role === "sales" ? <p className="text-sm">Somente a gestão comercial altera contas protegidas.</p> : (
            <form action={updateCompany} className="grid gap-3">
              <input type="hidden" name="id" value={c.id} /><CompanyFields c={c} />
              <button className={buttonCls}>Salvar</button>
            </form>
          )}
        </Card>
      </div>
    </>
  );
}
