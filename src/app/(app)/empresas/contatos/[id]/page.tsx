import Link from "next/link";
import { notFound } from "next/navigation";
import { buttonCls, Card, Field, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { ContactFields } from "@/modules/crm/forms";
import { uuid } from "@/modules/crm/schemas";
import { PERMISSION_LABEL, type Permission } from "@/modules/crm/util";
import { setPermission, updateContact } from "../../actions";

export default async function Page({ params, searchParams }:
  { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const id = uuid.safeParse((await params).id);
  if (!id.success) notFound();
  const { data: c } = await supabase.from("contacts")
    .select("id,name,job_title,email,phone,source,company_id,whatsapp_permission,permission_source,permission_at")
    .eq("workspace_id", workspace.id).eq("id", id.data).maybeSingle();
  if (!c) notFound();
  return (
    <>
      <PageHeader title={c.name}>
        <Link className={ghostCls} href={c.company_id ? `/empresas/${c.company_id}` : "/empresas/contatos"}>Voltar</Link>
      </PageHeader>
      <Flash params={await searchParams} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Permissão de WhatsApp">
          <p className="mb-3 text-sm">Atual: <strong>{PERMISSION_LABEL[c.whatsapp_permission as Permission]}</strong>
            {c.permission_at && ` · ${date(c.permission_at, workspace.timezone)} · origem: ${c.permission_source}`}</p>
          <form action={setPermission} className="grid gap-3">
            <input type="hidden" name="id" value={c.id} />
            <Field label="Nova situação"><select className={inputCls} name="permission" defaultValue={c.whatsapp_permission}>
              {Object.entries(PERMISSION_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
            <Field label="Origem (como e onde a pessoa autorizou ou pediu para sair)"><input className={inputCls} name="permission_source" required /></Field>
            <button className={buttonCls}>Registrar</button>
          </form>
        </Card>
        <Card title="Dados do contato">
          <form action={updateContact} className="grid gap-3">
            <input type="hidden" name="id" value={c.id} /><ContactFields c={c} />
            <button className={buttonCls}>Salvar</button>
          </form>
        </Card>
      </div>
    </>
  );
}
