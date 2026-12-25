import Link from "next/link";
import { buttonCls, Card, Empty, Flash, ghostCls, inputCls, PageHeader, Pagination, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";
import { CompanyFields } from "@/modules/crm/forms";
import { orIlike, PAGE_SIZE, pageNumber, searchTerm } from "@/modules/crm/util";
import { createCompany, searchContacts } from "./actions";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { supabase, workspace, role } = await requireContext(COMMERCIAL);
  const sp = await searchParams;
  const page = pageNumber(sp.p), term = searchTerm(sp.q), uf = /^[A-Za-z]{2}$/.test(sp.uf ?? "") ? sp.uf!.toUpperCase() : "";
  let query = supabase.from("companies").select("id,name,domain,city,state,contacts(email,phone)").eq("workspace_id", workspace.id)
    .order("name").order("id").range((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  if (term) query = query.or(orIlike(["name", "document", "domain", "city"], term));
  if (uf) query = query.eq("state", uf);
  const { data, error } = await query;
  const rows = (data ?? []).slice(0, PAGE_SIZE);
  return (
    <>
      <PageHeader title="Empresas" hint="Cadastro comercial da operação">
        <div className="flex flex-wrap gap-2">
          <form action={searchContacts}><button className={buttonCls}>Buscar contatos</button></form>
          <Link className={ghostCls} href="/empresas/contatos">Contatos</Link>
          {role !== "sales" && (
            <form action="/empresas/exportar" className="flex flex-wrap gap-2">
              <button className={ghostCls} name="tipo" value="empresas">Exportar empresas</button>
              <button className={ghostCls} name="tipo" value="contatos">Exportar contatos</button>
            </form>
          )}
        </div>
      </PageHeader>
      <Flash params={sp} />
      <form className="mb-4 flex flex-wrap gap-2">
        <input className={inputCls + " sm:max-w-xs"} name="q" defaultValue={sp.q} placeholder="Nome, documento, domínio ou cidade" aria-label="Buscar" />
        <input className={inputCls + " max-w-24"} name="uf" defaultValue={uf} maxLength={2} placeholder="UF" aria-label="UF" />
        <button className={ghostCls}>Filtrar</button>
      </form>
      {error ? <Empty>Não foi possível carregar as empresas. Tente novamente.</Empty>
        : !rows.length ? <Empty>Nenhuma empresa encontrada.</Empty> : (
          <Table head={["Empresa", "Domínio", "Cidade", "E-mail", "Telefone"]}>
            {rows.map((c) => (
              <tr key={c.id}><td><Link className="font-medium underline" href={`/empresas/${c.id}`}>{c.name}</Link></td>
                <td>{c.domain ?? "—"}</td><td>{[c.city, c.state].filter(Boolean).join("/") || "—"}</td>
                <td>{c.contacts.find((x) => x.email)?.email ?? "—"}</td><td>{c.contacts.find((x) => x.phone)?.phone ?? "—"}</td></tr>
            ))}
          </Table>
        )}
      <Pagination page={page} hasNext={(data?.length ?? 0) > PAGE_SIZE} base={`/empresas?${new URLSearchParams({ q: sp.q ?? "", uf })}`} />
      <div className="mt-6"><Card title="Nova empresa">
        <form action={createCompany} className="grid gap-3 sm:grid-cols-2">
          <CompanyFields /><button className={buttonCls + " sm:col-span-2"}>Cadastrar</button>
        </form>
      </Card></div>
    </>
  );
}
