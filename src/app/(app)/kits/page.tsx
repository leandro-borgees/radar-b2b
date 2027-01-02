import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Pagination } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { brl, date, today } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { loadCatalog } from "@/modules/kits/catalog";
import { kitItems, kitViability, TIERS, tiersOf, unknowns, type Tier } from "@/modules/kits/rules";
import { PAGE_SIZE, pageOf } from "@/modules/sales/db";
import { createKit, toggleKit } from "./actions";

type Params = { ocasiao?: string; faixa?: string; quantidade?: string; data?: string; p?: string; ok?: string; erro?: string };

export default async function Kits({ searchParams }: { searchParams: Promise<Params> }) {
  const { supabase, workspace, role } = await requireContext([...COMMERCIAL, "media"]);
  const sp = await searchParams;
  const page = pageOf(sp.p);
  const commercial = role !== "media";
  const [{ data: kits, error }, products] = await Promise.all([
    supabase.from("kits").select("id,name,occasion,tier,items,active").eq("workspace_id", workspace.id).order("occasion").order("name"),
    loadCatalog(supabase, workspace.id),
  ]);
  if (error) throw new Error(error.message);
  const quantity = Math.max(0, Math.floor(Number(sp.quantidade) || 0));
  const list = (kits ?? []).filter((k) => (!sp.ocasiao || k.occasion === sp.ocasiao) && (!sp.faixa || k.tier === sp.faixa));
  const occasions = [...new Set((kits ?? []).map((k) => k.occasion as string))].sort();
  const usable = products.filter((p) => p.available && p.commercial?.supplier_lead_days != null && tiersOf(p.commercial.price_tiers).length);
  const base = `/kits?ocasiao=${encodeURIComponent(sp.ocasiao ?? "")}&faixa=${encodeURIComponent(sp.faixa ?? "")}&quantidade=${quantity || ""}&data=${encodeURIComponent(sp.data ?? "")}`;

  return (
    <>
      <PageHeader title="Kits" hint="Por ocasião e faixa. A viabilidade é recalculada com os dados atuais do catálogo.">
        {commercial && <Link className={ghostCls} href="/kits/configurar">Configurar kit para um pedido</Link>}
      </PageHeader>
      <Flash params={sp} />
      {!commercial && <p className="mb-4 rounded-md bg-amber-50 p-3 text-sm">Seu papel não tem acesso a preços e prazos; a viabilidade não é calculada.</p>}
      <form className="mb-4 flex flex-wrap gap-2">
        <select className={`${inputCls} max-w-48`} name="ocasiao" defaultValue={sp.ocasiao ?? ""} aria-label="Ocasião">
          <option value="">Todas as ocasiões</option>{occasions.map((o) => <option key={o}>{o}</option>)}
        </select>
        <select className={`${inputCls} max-w-48`} name="faixa" defaultValue={sp.faixa ?? ""} aria-label="Faixa">
          <option value="">Todas as faixas</option>{Object.entries(TIERS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        {commercial && <input className={`${inputCls} max-w-40`} name="quantidade" type="number" min={1} defaultValue={quantity || ""} placeholder="Nº de kits" aria-label="Número de kits" />}
        {commercial && <input className={`${inputCls} max-w-44`} name="data" type="date" defaultValue={sp.data} aria-label="Data necessária" />}
        <button className={ghostCls}>Filtrar</button>
      </form>
      {commercial && (
        <details className="mb-4">
          <summary className="cursor-pointer text-sm font-semibold text-ink">+ Novo kit</summary>
          <div className="mt-3"><Card>
            {!usable.length ? <p className="text-sm">Nenhum produto disponível com preço e prazo. <Link className="underline" href="/catalogo/pendencias">Ver pendências do catálogo</Link></p> : (
              <form action={createKit} className="grid gap-3 sm:grid-cols-3">
                <Field label="Nome"><input className={inputCls} name="name" required /></Field>
                <Field label="Ocasião"><input className={inputCls} name="occasion" required list="occasions" /></Field>
                <datalist id="occasions">{occasions.map((o) => <option key={o} value={o} />)}</datalist>
                <Field label="Faixa"><select className={inputCls} name="tier">{Object.entries(TIERS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
                {Array.from({ length: 6 }, (_, i) => (
                  <div key={i} className="flex gap-2 sm:col-span-3">
                    <select className={inputCls} name={`product_${i}`} aria-label={`Produto ${i + 1}`} required={i === 0}>
                      <option value="">{i ? "Sem item" : "Escolha o produto"}</option>{usable.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                    <input className={`${inputCls} max-w-28`} name={`per_kit_${i}`} type="number" min={1} defaultValue={1} aria-label={`Unidades do produto ${i + 1} por kit`} />
                  </div>
                ))}
                <button className={buttonCls}>Criar kit</button>
              </form>
            )}
          </Card></div>
        </details>
      )}
      {!list.length ? <Empty>Nenhum kit.</Empty> : (
        <div className="grid gap-3 md:grid-cols-2">
          {list.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map((k) => {
            const items = kitItems(k.items);
            const v = commercial && quantity
              ? kitViability(items, products, { quantity, today: today(workspace.timezone), neededBy: sp.data || null, rules: workspace.commercial_rules })
              : null;
            return (
              <Card key={k.id} title={k.name}>
                <p className="mb-2 text-sm">{k.occasion} · {TIERS[k.tier as Tier]} {!k.active && <Badge tone="warn">Inativo</Badge>}</p>
                <ul className="text-sm">{items.map((i) => <li key={i.product_id}>{i.per_kit} × {products.find((p) => p.id === i.product_id)?.name ?? "produto removido"}</li>)}</ul>
                {v?.viable && !!unknowns(items, products).length && (
                  <p className="mt-1 text-sm"><Badge tone="warn">Não prometer</Badge> {unknowns(items, products).join("; ")}</p>
                )}
                {commercial && !quantity && <p className="mt-2 text-sm text-muted">Informe o número de kits para ver preço e viabilidade.</p>}
                {v && (v.viable ? (
                  <p className="mt-2 text-sm">{unknowns(items, products).length ? <Badge tone="warn">Viável, com dados a confirmar</Badge> : <Badge tone="good">Viável</Badge>} {brl(v.unitCents!)} por kit, {brl(v.unitCents! * quantity)} no total, {v.lead} dias</p>
                ) : (
                  <p className="mt-2 text-sm"><Badge tone="warn">Não viável</Badge> {[...v.problems, ...(v.late ? [`não chega até ${date(sp.data)}`] : [])].join(", ")}</p>
                ))}
                {commercial && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {k.active && v?.viable && <Link className={buttonCls} href={`/cotacoes/gerar?kit=${k.id}&quantity=${quantity}&needed_by=${encodeURIComponent(sp.data ?? "")}`}>Cotar este kit</Link>}
                    <form action={toggleKit}><input type="hidden" name="id" value={k.id} /><input type="hidden" name="active" value={String(!k.active)} />
                      <button className={ghostCls}>{k.active ? "Desativar" : "Reativar"}</button></form>
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}
      <Pagination page={page} hasNext={list.length > page * PAGE_SIZE} base={base} />
    </>
  );
}
