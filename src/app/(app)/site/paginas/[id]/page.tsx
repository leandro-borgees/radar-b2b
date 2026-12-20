import { notFound } from "next/navigation";
import { buttonCls, Field, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { savePage } from "../../actions";

export default async function EditPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { supabase, workspace } = await requireContext(["owner", "commercial_manager", "media"]);
  const { id } = await params;
  const [{ data: page }, { data: categories }] = await Promise.all([
    supabase.from("landing_pages").select("id,title,slug,body,category_id,published").eq("workspace_id", workspace.id).eq("id", id).maybeSingle(),
    supabase.from("categories").select("id,name").eq("workspace_id", workspace.id).order("name"),
  ]);
  if (!page) notFound();
  return (
    <>
      <PageHeader title={page.title} hint={`/s/${workspace.slug}/campanha/${page.slug}`}>
        {page.published && <a className={ghostCls} href={`/s/${workspace.slug}/campanha/${page.slug}`} target="_blank" rel="noopener noreferrer">Ver página</a>}
      </PageHeader>
      <Flash params={await searchParams} />
      <form action={savePage} className="grid max-w-2xl gap-3">
        <input type="hidden" name="id" value={page.id} />
        <Field label="Título"><input className={inputCls} name="title" defaultValue={page.title} required /></Field>
        <Field label="Texto"><textarea className={inputCls} name="body" rows={8} defaultValue={page.body ?? ""} /></Field>
        <Field label="Vitrine (categoria com produtos publicados)">
          <select className={inputCls} name="category_id" defaultValue={page.category_id ?? ""}>
            <option value="">Sem vitrine</option>{categories?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
        <label className="text-sm"><input type="checkbox" name="published" defaultChecked={page.published} /> Publicada</label>
        <button className={buttonCls}>Salvar</button>
      </form>
    </>
  );
}
