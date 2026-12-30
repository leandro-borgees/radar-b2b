import Link from "next/link";
import { buttonCls, Card, Empty, Flash, ghostCls, inputCls, PageHeader, Pagination, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";
import { bestContact, type Contact } from "@/modules/contacts/classify";
import { withLastSeen } from "@/modules/contacts/find";
import { CompanyFields } from "@/modules/crm/forms";
import { orIlike, PAGE_SIZE, pageNumber, searchTerm } from "@/modules/crm/util";
import { createCompany, searchContacts } from "./actions";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { supabase, workspace, role } = await requireContext(COMMERCIAL);
  const sp = await searchParams;
  const page = pageNumber(sp.p), term = searchTerm(sp.q), uf = /^[A-Za-z]{2}$/.test(sp.uf ?? "") ? sp.uf!.toUpperCase() : "";
  let query = supabase.from("companies").select("id,name,domain,city,state,contacts(id,email,phone,status,confidence,created_at,validated_at,validation_level,contact_evidence(contact_id,observed_at,method))").eq("workspace_id", workspace.id)
    .order("name").order("id").range((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  if (term) query = query.or(orIlike(["name", "document", "domain", "city"], term));
  if (uf) query = query.eq("state", uf);
  const { data, error } = await query;
  type Listed = Contact & { contact_evidence: { contact_id: string; observed_at: string; method: string }[] };
  const rows = (data ?? []).slice(0, PAGE_SIZE).map((c) => {
    const list = c.contacts as unknown as Listed[];
    return { ...c, contacts: withLastSeen(list, list.flatMap((x) => x.contact_evidence)) };
  });
  return (
    <>
      <PageHeader title="Empresas" hint="Cadastro comercial da operação">
        <div className="flex flex-wrap gap-2">
          <form action={searchContacts}><button className={buttonCls}>Buscar contatos (até 20 empresas)</button></form>
          <Link className={ghostCls} href="/empresas/contatos">Contatos</Link>
          <Link className={ghostCls} href="/empresas/qualidade">Qualidade dos contatos</Link>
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
          <>
            <ul className="space-y-2 sm:hidden">
              {rows.map((c) => (
                <li key={c.id} className="rounded-lg border border-line bg-surface p-3 text-sm">
                  <p className="font-medium"><Link className="underline" href={`/empresas/${c.id}`}>{c.name}</Link></p>
                  <p className="mt-1 text-muted">{[c.city, c.state].filter(Boolean).join("/") || "cidade não informada"}{c.domain ? ` · ${c.domain}` : ""}</p>
                  <p className="mt-1 text-muted">{bestContact(c.contacts, "email")?.email ?? "sem e-mail"} · {bestContact(c.contacts, "phone")?.phone ?? "sem telefone"}</p>
                </li>
              ))}
            </ul>
            <div className="hidden sm:block">
              <Table head={["Empresa", "Domínio", "Cidade", "E-mail", "Telefone"]}>
                {rows.map((c) => (
                  <tr key={c.id}><td><Link className="font-medium underline" href={`/empresas/${c.id}`}>{c.name}</Link></td>
                    <td>{c.domain ?? "—"}</td><td>{[c.city, c.state].filter(Boolean).join("/") || "—"}</td>
                    <td>{bestContact(c.contacts, "email")?.email ?? "não informado"}</td>
                    <td>{bestContact(c.contacts, "phone")?.phone ?? "não informado"}</td></tr>
                ))}
              </Table>
            </div>
          </>
        )}
      <Pagination page={page} hasNext={(data?.length ?? 0) > PAGE_SIZE} base={`/empresas?${new URLSearchParams({ q: sp.q ?? "", uf })}`} />
      <details className="mt-6">
        <summary className="cursor-pointer text-sm font-semibold text-ink">+ Nova empresa</summary>
        <div className="mt-3"><Card>
          <form action={createCompany} className="grid gap-3 sm:grid-cols-2">
            <CompanyFields /><button className={buttonCls + " sm:col-span-2"}>Cadastrar</button>
          </form>
        </Card></div>
      </details>
    </>
  );
}
