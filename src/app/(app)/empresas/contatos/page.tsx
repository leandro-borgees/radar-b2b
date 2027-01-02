import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Flash, ghostCls, inputCls, PageHeader, Pagination, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";
import { ContactFields } from "@/modules/crm/forms";
import { orIlike, PAGE_SIZE, pageNumber, PERMISSION_LABEL, searchTerm, type Permission } from "@/modules/crm/util";
import { createContact } from "../actions";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const sp = await searchParams;
  const page = pageNumber(sp.p), term = searchTerm(sp.q);
  const permission = sp.permissao && Object.hasOwn(PERMISSION_LABEL, sp.permissao) ? sp.permissao : "";
  let query = supabase.from("contacts").select("id,name,phone,whatsapp_permission,companies(name)")
    .eq("workspace_id", workspace.id).order("name").order("id").range((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  if (term) query = query.or(orIlike(["name", "email", "phone"], term));
  if (permission) query = query.eq("whatsapp_permission", permission);
  const { data, error } = await query;
  const rows = (data ?? []).slice(0, PAGE_SIZE);
  return (
    <>
      <PageHeader title="Contatos"><Link className={ghostCls} href="/empresas">Empresas</Link></PageHeader>
      <Flash params={sp} />
      <form className="mb-4 flex flex-wrap gap-2">
        <input className={inputCls + " sm:max-w-xs"} name="q" defaultValue={sp.q} placeholder="Nome, e-mail ou telefone" aria-label="Buscar" />
        <select className={inputCls + " sm:max-w-xs"} name="permissao" defaultValue={permission} aria-label="Permissão de WhatsApp">
          <option value="">Todas as permissões</option>
          {Object.entries(PERMISSION_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <button className={ghostCls}>Filtrar</button>
      </form>
      {error ? <Empty>Não foi possível carregar os contatos.</Empty> : !rows.length ? <Empty>Nenhum contato encontrado.</Empty> : (
        <Table head={["Nome", "Empresa", "Telefone", "WhatsApp"]}>
          {rows.map((c) => (
            <tr key={c.id}><td><Link className="font-medium underline" href={`/empresas/contatos/${c.id}`}>{c.name}</Link></td>
              <td>{(c.companies as unknown as { name: string } | null)?.name ?? "—"}</td><td>{c.phone ?? "—"}</td>
              <td><Badge tone={c.whatsapp_permission === "opted_out" ? "bad" : "neutral"}>{PERMISSION_LABEL[c.whatsapp_permission as Permission]}</Badge></td></tr>
          ))}
        </Table>
      )}
      <Pagination page={page} hasNext={(data?.length ?? 0) > PAGE_SIZE} base={`/empresas/contatos?${new URLSearchParams({ q: sp.q ?? "", permissao: permission })}`} />
      <details className="mt-6">
        <summary className="cursor-pointer text-sm font-semibold text-ink">+ Novo contato sem empresa</summary>
        <div className="mt-3"><Card>
          <form action={createContact} className="grid gap-3 sm:grid-cols-2">
            <ContactFields /><button className={buttonCls + " sm:col-span-2"}>Cadastrar</button>
          </form>
        </Card></div>
      </details>
    </>
  );
}
