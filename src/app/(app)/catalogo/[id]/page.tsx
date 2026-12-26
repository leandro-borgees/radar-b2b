/* eslint-disable @next/next/no-img-element */
import { notFound } from "next/navigation";
import { buttonCls, Card, Field, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { catalogUrl, PRODUCT_COLUMNS, type Product } from "@/modules/site/data";
import { formatCustomFields } from "@/modules/site/form";
import { COMMERCIAL_COLUMNS } from "@/modules/kits/catalog";
import { formatTiers } from "@/modules/kits/enrich";
import { KINDS, tiersOf, type Commercial, type Supply } from "@/modules/kits/rules";
import { saveSupply } from "../../kits/actions";
import { addPhoto, removePhoto, saveCommercials, saveProduct } from "../actions";

export default async function EditProduct({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { supabase, workspace } = await requireContext(["owner", "commercial_manager"]);
  const { id } = await params;
  const [{ data }, { data: categories }] = await Promise.all([
    supabase.from("products").select(`${PRODUCT_COLUMNS},published,available`).eq("workspace_id", workspace.id).eq("id", id).maybeSingle(),
    supabase.from("categories").select("id,name").eq("workspace_id", workspace.id).order("name"),
  ]);
  if (!data) notFound();
  const { data: commercial } = await supabase.from("product_commercials").select(COMMERCIAL_COLUMNS)
    .eq("workspace_id", workspace.id).eq("product_id", id).maybeSingle();
  const c = commercial as unknown as Commercial | null;
  const supply = await supabase.from("product_supply").select("kind,stock_quantity,stock_checked_on,size_label")
    .eq("workspace_id", workspace.id).eq("product_id", id).maybeSingle();
  const s = supply.data as Supply | null;
  const amount = (v: number | null | undefined) => (v == null ? "" : (v / 100).toFixed(2).replace(".", ","));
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
          <button className={buttonCls}>Enviar foto (até 4 MB)</button>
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
      <div className="mt-4">
        <Card title="Dados comerciais (internos: não aparecem no site nem na proposta)">
          <form action={saveCommercials} className="grid gap-3 md:grid-cols-3">
            <input type="hidden" name="id" value={p.id} />
            <Field label="Custo unitário do insumo"><input className={inputCls} name="cost" inputMode="decimal" defaultValue={amount(c?.cost_cents)} placeholder="não informado" /></Field>
            <Field label="Margem mínima (%)"><input className={inputCls} name="min_margin" inputMode="decimal" defaultValue={amount(c?.min_margin_bps)} placeholder="regra da operação" /></Field>
            <Field label="Técnica"><input className={inputCls} name="technique" defaultValue={c?.technique ?? ""} /></Field>
            <Field label="Prazo do fornecedor (dias)"><input className={inputCls} name="supplier_lead_days" type="number" min={0} defaultValue={c?.supplier_lead_days ?? ""} placeholder="não informado" /></Field>
            <Field label="Dias de arte"><input className={inputCls} name="art_days" type="number" min={0} defaultValue={c?.art_days ?? ""} placeholder="regra da operação" /></Field>
            <Field label="Dias de personalização"><input className={inputCls} name="personalization_days" type="number" min={0} defaultValue={c?.personalization_days ?? ""} placeholder="regra da operação" /></Field>
            <div className="md:col-span-3"><Field label="Faixas por volume (quantidade:preço unitário; ...)"><input className={inputCls} name="price_tiers" defaultValue={formatTiers(tiersOf(c?.price_tiers))} placeholder="50:12,00; 100:10,50" /></Field></div>
            <Field label="Frete"><textarea className={inputCls} name="freight_note" rows={3} defaultValue={c?.freight_note ?? ""} /></Field>
            <div className="md:col-span-2"><Field label="Condições comerciais"><textarea className={inputCls} name="conditions" rows={3} defaultValue={c?.conditions ?? ""} /></Field></div>
            <label className="text-sm md:col-span-3"><input type="checkbox" name="min_confirmed" /> Confirmo a quantidade mínima ({p.min_quantity}){c?.reviewed_at && " (já confirmada antes)"}</label>
            <button className={buttonCls}>Salvar dados comerciais</button>
          </form>
        </Card>
      </div>
      <div className="mt-4">
        <Card title="Estoque, tamanho e tipo (usados nos kits)">
          {supply.error ? <p className="text-sm">Estoque e tamanho: não informados. O cadastro depende da migração 0043.</p> : (
            <form action={saveSupply} className="grid gap-3 md:grid-cols-3">
              <input type="hidden" name="id" value={p.id} />
              <Field label="Tipo do item"><select className={inputCls} name="kind" defaultValue={s?.kind ?? "product"}>
                {Object.entries(KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
              <Field label="Estoque disponível (unidades)"><input className={inputCls} name="stock_quantity" type="number" min={0} defaultValue={s?.stock_quantity ?? ""} placeholder="não informado" /></Field>
              <Field label="Tamanho ou dimensões"><input className={inputCls} name="size_label" maxLength={120} defaultValue={s?.size_label ?? ""} placeholder="não informado" /></Field>
              {s?.stock_checked_on && <p className="text-sm text-stone-600 md:col-span-3">Estoque informado em {s.stock_checked_on.split("-").reverse().join("/")}.</p>}
              <button className={buttonCls}>Salvar estoque e tamanho</button>
            </form>
          )}
        </Card>
      </div>
    </>
  );
}
