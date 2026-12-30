import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Flash, ghostCls, inputCls, PageHeader, Pagination, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";
import { likeTerm, PAGE_SIZE, pageOf } from "@/modules/sales/db";
import { createCategory, createProduct } from "./actions";

export default async function Catalog({ searchParams }: { searchParams: Promise<{ q?: string; cat?: string; p?: string; ok?: string; erro?: string }> }) {
  const { supabase, workspace, role } = await requireContext([...COMMERCIAL, "media"]);
  const sp = await searchParams;
  const page = pageOf(sp.p);
  let query = supabase.from("products").select("id,name,code,published,available,category_id").eq("workspace_id", workspace.id)
    .order("name").range((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  if (sp.q) query = query.ilike("name", likeTerm(sp.q));
  if (sp.cat) query = query.eq("category_id", sp.cat);
  const [{ data: products, error }, { data: categories }] = await Promise.all([
    query, supabase.from("categories").select("id,name").eq("workspace_id", workspace.id).order("name"),
  ]);
  if (error) throw new Error(error.message);
  const canWrite = role === "owner" || role === "commercial_manager";
  return (
    <>
      <PageHeader title="Catálogo" hint="Só produtos publicados e disponíveis aparecem no site.">
        {role !== "media" && <Link className={ghostCls} href="/catalogo/pendencias">Pendências e importação</Link>}
      </PageHeader>
      <Flash params={sp} />
      <form className="mb-4 flex flex-wrap gap-2">
        <input className={`${inputCls} max-w-xs`} name="q" defaultValue={sp.q} placeholder="Buscar por nome" aria-label="Buscar" />
        <select className={`${inputCls} max-w-xs`} name="cat" defaultValue={sp.cat} aria-label="Categoria">
          <option value="">Todas as categorias</option>{categories?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <button className={ghostCls}>Filtrar</button>
      </form>
      {canWrite && (
        <details className="mb-4">
          <summary className="cursor-pointer text-sm font-semibold text-ink">+ Novo produto ou categoria</summary>
          <div className="mt-3 grid gap-4 md:grid-cols-2">
            <Card title="Novo produto"><form action={createProduct} className="flex gap-2"><input className={inputCls} name="name" required aria-label="Nome do produto" placeholder="Nome" /><button className={buttonCls}>Criar</button></form></Card>
            <Card title="Nova categoria"><form action={createCategory} className="flex gap-2"><input className={inputCls} name="name" required aria-label="Nome da categoria" placeholder="Ex.: Garrafas" /><button className={buttonCls}>Criar</button></form></Card>
          </div>
        </details>
      )}
      {!products?.length ? <Empty>Nenhum produto encontrado.</Empty> : (
        <>
          <ul className="space-y-2 sm:hidden">
            {products.slice(0, PAGE_SIZE).map((p) => (
              <li key={p.id} className="rounded-lg border border-line bg-surface p-3 text-sm">
                <div className="flex items-start justify-between gap-2">
                  <p className="font-medium">{canWrite ? <Link className="underline" href={`/catalogo/${p.id}`}>{p.name}</Link> : p.name}</p>
                  <Badge tone={p.published && p.available ? "good" : "warn"}>{!p.published ? "Rascunho" : p.available ? "No site" : "Indisponível"}</Badge>
                </div>
                <p className="mt-1 text-muted">{p.code ?? "sem código"} · {categories?.find((c) => c.id === p.category_id)?.name ?? "sem categoria"}</p>
              </li>
            ))}
          </ul>
          <div className="hidden sm:block">
            <Table head={["Produto", "Código", "Categoria", "Situação"]}>
              {products.slice(0, PAGE_SIZE).map((p) => (
                <tr key={p.id}>
                  <td>{canWrite ? <Link className="underline" href={`/catalogo/${p.id}`}>{p.name}</Link> : p.name}</td>
                  <td>{p.code ?? "—"}</td>
                  <td>{categories?.find((c) => c.id === p.category_id)?.name ?? "—"}</td>
                  <td><Badge tone={p.published && p.available ? "good" : "warn"}>{!p.published ? "Rascunho" : p.available ? "No site" : "Indisponível"}</Badge></td>
                </tr>
              ))}
            </Table>
          </div>
        </>
      )}
      <Pagination page={page} hasNext={(products?.length ?? 0) > PAGE_SIZE} base={`/catalogo?q=${encodeURIComponent(sp.q ?? "")}&cat=${encodeURIComponent(sp.cat ?? "")}`} />
    </>
  );
}
