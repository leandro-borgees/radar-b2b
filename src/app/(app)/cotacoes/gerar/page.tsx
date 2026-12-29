import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { brl, date, today } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { loadCatalog } from "@/modules/kits/catalog";
import { optionalCents } from "@/modules/kits/enrich";
import { confirmedParams, loadConfirmed } from "@/modules/meetings/confirmed";
import { TIERS } from "@/modules/kits/rules";
import {
  isOption, kitOption, quantityOptions, rangeOptions, type Briefing, type Excluded, type Kit, type Option,
} from "@/modules/sales/briefing";
import { maxDiscountCents, money } from "@/modules/sales/pricing";
import { generateQuote } from "../actions";

const FIELDS = ["product", "quantity", "needed_by", "occasion", "engraving", "variant", "freight", "discount", "engraving_cost", "packaging_cost", "freight_cost"] as const;
type Params = Partial<Record<(typeof FIELDS)[number] | "kit" | "opportunity" | "ok" | "erro", string>>;

/** Só há desconto máximo quando todos os custos são conhecidos. */
function maxLabel(o: Option, b: Briefing) {
  if (o.pending.length) return "pendente de custos";
  const max = maxDiscountCents({
    subtotal: o.totalCents - b.extras.freightCents + b.extras.discountCents, freightCents: b.extras.freightCents,
    costCents: o.costCents - o.feeCents, feeBps: b.rules.fee_bps, minMarginBps: o.requiredBps,
  });
  return max === null ? "nenhum" : brl(max);
}

export default async function Generate({ searchParams }: { searchParams: Promise<Params> }) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const raw = await searchParams;
  // Aberto pela oportunidade ou pela reunião: começa com o que foi confirmado, sem redigitar.
  const confirmed = raw.opportunity ? await loadConfirmed(supabase, workspace.id, raw.opportunity) : null;
  const sp: Params = confirmed && raw.quantity === undefined ? { ...confirmedParams(confirmed, "quote"), ...raw } : raw;
  const [products, { data: kits }, { data: opportunities }] = await Promise.all([
    loadCatalog(supabase, workspace.id),
    supabase.from("kits").select("id,name,occasion,tier,items,active").eq("workspace_id", workspace.id).eq("active", true).order("name"),
    supabase.from("opportunities").select("id,title").eq("workspace_id", workspace.id).order("created_at", { ascending: false }).limit(100),
  ]);
  // A oportunidade de origem pode ser mais antiga que as 100 da lista.
  const origin = raw.opportunity && !opportunities?.some((x) => x.id === raw.opportunity)
    ? (await supabase.from("opportunities").select("id,title").eq("workspace_id", workspace.id).eq("id", raw.opportunity).maybeSingle()).data : null;
  const choices = [...(origin ? [origin] : []), ...(opportunities ?? [])];
  const occasions = [...new Set((kits ?? []).map((k) => k.occasion as string))].sort();
  const product = products.find((p) => p.id === sp.product);
  const quantity = Number(sp.quantity);

  let briefing: Briefing | null = null, problem = "";
  if (sp.quantity) {
    try {
      if (!Number.isInteger(quantity) || quantity < 1) throw new Error("Quantidade inválida.");
      briefing = {
        quantity, today: today(workspace.timezone), neededBy: sp.needed_by || null, rules: workspace.commercial_rules,
        extras: {
          freightCents: money(sp.freight ?? "", "frete"), discountCents: money(sp.discount ?? "", "desconto"),
          engravingCostCents: optionalCents(sp.engraving_cost ?? "", "custo de gravação"),
          packagingCostCents: optionalCents(sp.packaging_cost ?? "", "custo de embalagem"),
          freightCostCents: optionalCents(sp.freight_cost ?? "", "custo de frete"),
        },
      };
    } catch (e) {
      problem = (e as Error).message;
    }
  }

  let options: Option[] = [];
  const excluded: Excluded[] = [];
  if (briefing) {
    const choice = { engraving: sp.engraving, variant: sp.variant };
    try {
      const requested = product ? quantityOptions(product, briefing, choice) : [];
      const fromKits = (kits ?? [])
        .filter((k) => (sp.kit ? k.id === sp.kit : sp.occasion && k.occasion === sp.occasion))
        .map((k) => kitOption(k as Kit, products, briefing!, TIERS[(k as Kit).tier]));
      // Gravação e variante entram nas alternativas também: o cartão mostra o que o rascunho vai gravar.
      const range = sp.kit || sp.occasion ? [] : rangeOptions(products, briefing, product?.category_id ?? null, choice)
        .filter((o) => o.refId !== product?.id);
      const all = [...requested, ...fromKits, ...range];
      options = all.filter(isOption);
      excluded.push(...all.filter((o): o is Excluded => !isOption(o)));
    } catch (e) {
      problem = (e as Error).message;
    }
  }
  const query = new URLSearchParams(Object.entries(sp).filter(([k, v]) => v && k !== "ok" && k !== "erro") as [string, string][]).toString();

  return (
    <>
      <PageHeader title="Opções por briefing" hint="Preço, custo, margem e prazo vêm do catálogo e das regras comerciais. Regras por segmento ou campanha são conferidas no rascunho.">
        <Link className={ghostCls} href="/catalogo/pendencias">Pendências do catálogo</Link>
      </PageHeader>
      <Flash params={{ ok: sp.ok, erro: problem || sp.erro }} />
      {briefing && product && (
        (!!sp.engraving && !product.engraving_types.includes(sp.engraving)) || (!!sp.variant && !product.variants.some((v) => v.name === sp.variant))
      ) && <p role="alert" className="mb-4 rounded-md bg-amber-50 p-3 text-sm">Gravação ou variante não cadastrada em {product.name}: não será gravada no rascunho.</p>}
      {confirmed && (
        <p className="mb-3 text-sm">Orçamento total confirmado pelo cliente: {confirmed.budgetCents ? brl(confirmed.budgetCents) : "não informado"}. Ele serve de comparação e não altera preços.</p>
      )}
      <Card title="Briefing">
        {sp.kit && (
          <p className="mb-3 text-sm">Cotando o kit {kits?.find((k) => k.id === sp.kit)?.name ?? "não encontrado ou inativo"}.{" "}
            <Link className="underline" href="/cotacoes/gerar">Limpar kit</Link></p>
        )}
        <form className="grid gap-3 sm:grid-cols-3">
          {sp.kit && <input type="hidden" name="kit" value={sp.kit} />}
          <Field label="Produto">
            <select className={inputCls} name="product" defaultValue={sp.product ?? ""}>
              <option value="">Qualquer um viável</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
          <Field label="Ou kits da ocasião">
            <select className={inputCls} name="occasion" defaultValue={sp.occasion ?? ""}>
              <option value="">Nenhuma</option>{occasions.map((o) => <option key={o}>{o}</option>)}
            </select>
          </Field>
          <Field label="Quantidade (unidades ou kits)"><input className={inputCls} name="quantity" type="number" min={1} required defaultValue={sp.quantity} /></Field>
          <Field label="Data em que o cliente precisa"><input className={inputCls} name="needed_by" type="date" defaultValue={sp.needed_by} /></Field>
          <Field label="Gravação"><input className={inputCls} name="engraving" defaultValue={sp.engraving} list="engravings" /></Field>
          <datalist id="engravings">{product?.engraving_types.map((e) => <option key={e} value={e} />)}</datalist>
          <Field label="Variante"><input className={inputCls} name="variant" defaultValue={sp.variant} list="variants" /></Field>
          <datalist id="variants">{product?.variants.map((v) => <option key={v.name} value={v.name} />)}</datalist>
          <Field label="Frete cobrado"><input className={inputCls} name="freight" inputMode="decimal" defaultValue={sp.freight} /></Field>
          <Field label="Desconto"><input className={inputCls} name="discount" inputMode="decimal" defaultValue={sp.discount} /></Field>
          <Field label="Custo de gravação (total)"><input className={inputCls} name="engraving_cost" inputMode="decimal" defaultValue={sp.engraving_cost} /></Field>
          <Field label="Custo de embalagem (total)"><input className={inputCls} name="packaging_cost" inputMode="decimal" defaultValue={sp.packaging_cost} /></Field>
          <Field label="Custo de frete (total)"><input className={inputCls} name="freight_cost" inputMode="decimal" defaultValue={sp.freight_cost} /></Field>
          {sp.opportunity && <input type="hidden" name="opportunity" value={sp.opportunity} />}
          <div className="self-end"><button className={buttonCls}>Calcular opções</button></div>
        </form>
      </Card>

      {briefing && (
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          {!options.length && <Empty>Nenhuma opção viável. Veja os motivos abaixo ou complete o catálogo.</Empty>}
          {options.map((o) => (
            <Card key={o.key + o.label} title={`${o.label}: ${o.title}`}>
              <ul className="text-sm">
                {o.items.map((i) => (
                  <li key={i.description}>{i.quantity} × {i.description} a {brl(i.unit_price_cents)}
                    {(i.variant || i.engraving) && ` (${[i.variant, i.engraving].filter(Boolean).join(", ")})`}</li>
                ))}
              </ul>
              <p className="mt-2 text-sm">Total <strong>{brl(o.totalCents)}</strong> · custo interno {brl(o.costCents)} · margem {(o.marginBps / 100).toFixed(1)}% (mínimo {(o.requiredBps / 100).toFixed(1)}%)</p>
              {!!confirmed?.budgetCents && o.totalCents > confirmed.budgetCents && (
                <p className="text-sm"><Badge tone="bad">Acima do orçamento confirmado</Badge> {brl(o.totalCents - confirmed.budgetCents)} no total</p>
              )}
              <p className="text-sm">Contribuição {brl(o.totalCents - o.costCents)} · desconto máximo {maxLabel(o, briefing!)}</p>
              <p className="text-sm">Entrega estimada em {date(o.deliveryEstimate)} ({o.leadDays} dias)</p>
              {!!o.missingCosts.length && <p className="text-sm text-amber-900">Margem parcial: custo de {o.missingCosts.join(", ")} não informado. Informe (0 se não houver) antes de publicar.</p>}
              {!!o.reasons.length && <p className="my-1 text-sm"><Badge tone="warn">Exige aprovação da gestão</Badge> {o.reasons.join("; ")}</p>}
              <form action={generateQuote} className="mt-2 flex flex-wrap gap-2">
                <input type="hidden" name="query" value={query} />
                <input type="hidden" name="kind" value={o.kind} /><input type="hidden" name="ref_id" value={o.refId} />
                <input type="hidden" name="quantity" value={o.quantity} />
                {FIELDS.filter((f) => f !== "quantity" && f !== "product").map((f) => <input key={f} type="hidden" name={f} value={sp[f] ?? ""} />)}
                <select className={`${inputCls} max-w-xs`} name="opportunity_id" required aria-label="Oportunidade" defaultValue={sp.opportunity ?? ""}>
                  <option value="">Oportunidade</option>{choices.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}
                </select>
                <input className={`${inputCls} max-w-48`} name="billed_by" required defaultValue={workspace.name} aria-label="Quem fatura" />
                <button className={buttonCls}>Criar rascunho</button>
              </form>
            </Card>
          ))}
        </div>
      )}
      {!!excluded.length && (
        <div className="mt-4">
          <Card title="Fora das opções">
            <ul className="text-sm">{excluded.map((e, i) => <li key={i}>{e.title}: {e.problems.join(", ")}</li>)}</ul>
          </Card>
        </div>
      )}
    </>
  );
}
