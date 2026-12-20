/* eslint-disable @next/next/no-img-element */
import { notFound } from "next/navigation";
import { buttonCls, Card, Field, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { catalogUrl, PRODUCT_COLUMNS, type Product } from "@/modules/site/data";
import { formatCustomFields } from "@/modules/site/form";
import { addPhoto, removePhoto, saveProduct } from "../actions";

export default async function EditProduct({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { supabase, workspace } = await requireContext(["owner", "commercial_manager"]);
  const { id } = await params;
  const [{ data }, { data: categories }] = await Promise.all([
    supabase.from("products").select(`${PRODUCT_COLUMNS},published,available`).eq("workspace_id", workspace.id).eq("id", id).maybeSingle(),
    supabase.from("categories").select("id,name").eq("workspace_id", workspace.id).order("name"),
  ]);
  if (!data) notFound();
  const p = data as unknown as Product & { published: boolean; available: boolean };
  return (
    <>
      <PageHeader title={p.name} />
      <Flash params={await searchParams} />
      <Card title="Fotos">
        <div className="mb-3 flex flex-wrap gap-3">
          {p.photos.map((ph) => (
            <form key={ph} action={removePhoto} className="w-28">
              <input type="hidden" name="id" value={p.id} /><input type="hidden" name="path" value={ph} />
              <img src={catalogUrl(ph)} alt="" className="aspect-square w-full rounded border object-cover" />
              <button className={`${ghostCls} mt-1 w-full`}>Remover</button>
            </form>
          ))}
        </div>
        <form action={addPhoto} className="flex flex-wrap gap-2">
          <input type="hidden" name="id" value={p.id} />
          <input type="file" name="photo" required accept="image/png,image/jpeg,image/webp" aria-label="Foto" />
          <button className={buttonCls}>Enviar foto (até 5 MB)</button>
        </form>
      </Card>
      <form action={saveProduct} className="mt-4 grid gap-3 md:grid-cols-2">
        <input type="hidden" name="id" value={p.id} />
        <Field label="Nome"><input className={inputCls} name="name" defaultValue={p.name} required /></Field>
        <Field label="Código"><input className={inputCls} name="code" defaultValue={p.code ?? ""} /></Field>
        <Field label="Categoria">
          <select className={inputCls} name="category_id" defaultValue={p.category_id ?? ""}>
            <option value="">Sem categoria</option>{categories?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
        <Field label="Material"><input className={inputCls} name="material" defaultValue={p.material ?? ""} /></Field>
        <Field label="Gravações (separadas por vírgula)"><input className={inputCls} name="engraving_types" defaultValue={p.engraving_types.join(", ")} /></Field>
        <Field label="Quantidade mínima"><input className={inputCls} name="min_quantity" type="number" min={1} defaultValue={p.min_quantity} /></Field>
        <Field label="Descrição"><textarea className={inputCls} name="description" rows={5} defaultValue={p.description ?? ""} /></Field>
        <Field label="Variações (uma por linha)"><textarea className={inputCls} name="variants" rows={5} defaultValue={p.variants.map((v) => v.name).join("\n")} /></Field>
        <div className="md:col-span-2">
          <Field label="Campos do formulário (um por linha: Rótulo | texto, numero ou lista | obrigatorio ou opcional | opção; opção)">
            <textarea className={inputCls} name="custom_fields" rows={4} defaultValue={formatCustomFields(p.custom_fields)} />
          </Field>
        </div>
        <label className="text-sm"><input type="checkbox" name="published" defaultChecked={p.published} /> Publicado no site</label>
        <label className="text-sm"><input type="checkbox" name="available" defaultChecked={p.available} /> Disponível</label>
        <button className={buttonCls}>Salvar</button>
      </form>
    </>
  );
}
