/* eslint-disable @next/next/no-img-element */
import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { brl, date, today } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { catalogUrl } from "@/modules/site/data";
import { aiConfigured } from "@/modules/ai/client";
import { aiDeps } from "@/modules/ai/service";
import { rankWithAi } from "@/modules/kits/ai-ranking";
import { loadCatalog } from "@/modules/kits/catalog";
import { buildOptions, evaluateKit, MAX_ITEMS, parseRequest, withAddOns, type Evaluated, type KitRequest } from "@/modules/kits/configure";
import { loadKitMetrics } from "@/modules/kits/recommendations";
import { KINDS, kindOf, type KitItem } from "@/modules/kits/rules";
import { confirmedParams, loadConfirmed } from "@/modules/meetings/confirmed";
import type { Kit } from "@/modules/sales/briefing";
import { createKit, quoteKit, saveKitRecommendation } from "../actions";

type Params = Record<string, string | undefined>;
const pct = (bps: number) => `${(bps / 100).toFixed(1)}%`;

export default async function Configure({ searchParams }: { searchParams: Promise<Params> }) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const raw = await searchParams;
  // Aberto pela oportunidade: começa com o que foi confirmado na reunião.
  const confirmed = raw.opportunity ? await loadConfirmed(supabase, workspace.id, raw.opportunity) : null;
  const sp: Params = confirmed && raw.quantity === undefined ? { ...confirmedParams(confirmed, "kit"), ...raw } : raw;
  const [products, { data: kits }, { data: categories }, { data: opportunities }, metrics] = await Promise.all([
    loadCatalog(supabase, workspace.id),
    supabase.from("kits").select("id,name,occasion,tier,items,active").eq("workspace_id", workspace.id).eq("active", true).order("name"),
    supabase.from("categories").select("id,name").eq("workspace_id", workspace.id).order("name"),
    supabase.from("opportunities").select("id,title").eq("workspace_id", workspace.id).order("created_at", { ascending: false }).limit(100),
    loadKitMetrics(supabase, workspace.id),
  ]);
  const custom: KitItem[] = Array.from({ length: MAX_ITEMS }, (_, i) => ({ product_id: sp[`item_${i}`] ?? "", per_kit: Number(sp[`qty_${i}`] || 1) }))
    .filter((i) => i.product_id);
  const params = Object.entries(sp).filter(([k, v]) => v && k !== "ok" && k !== "erro" && k !== "ia") as [string, string][];
  const query = new URLSearchParams(params).toString();

  let request: KitRequest | null = null, problem = "";
  if (sp.quantity) {
    try {
      request = parseRequest((k) => sp[k] ?? "", today(workspace.timezone), workspace.commercial_rules);
    } catch (e) {
      problem = (e as Error).message;
    }
  }
  const built = request ? buildOptions(products, (kits ?? []) as Kit[], request) : null;
  const mine = request && custom.length ? evaluateKit(withAddOns(custom, request.addOns), products, request) : null;
  // Só quando pedido pelo botão: os links de ajuste não carregam o parâmetro, para não gastar de novo.
  const opinion = sp.ia === "1" && request && built ? await rankWithAi(aiDeps(workspace.id), request, built.options) : null;
  // A oportunidade de origem pode ser mais antiga que as 100 da lista.
  const origin = sp.opportunity && !opportunities?.some((x) => x.id === sp.opportunity)
    ? (await supabase.from("opportunities").select("id,title").eq("workspace_id", workspace.id).eq("id", sp.opportunity).maybeSingle()).data : null;
  const choices = [...(origin ? [origin] : []), ...(opportunities ?? [])];
  const nameOf = (id: string) => products.find((p) => p.id === id)?.name ?? "produto removido";

  const adjust = (items: KitItem[]) => {
    const next = new URLSearchParams(params.filter(([k]) => !k.startsWith("item_") && !k.startsWith("qty_")));
    items.forEach((i, n) => { next.set(`item_${n}`, i.product_id); next.set(`qty_${n}`, String(i.per_kit)); });
    return `/kits/configurar?${next}`;
  };
  const hidden = (items: KitItem[]) => items.map((i, n) => (
    <span key={i.product_id}><input type="hidden" name={`product_${n}`} value={i.product_id} /><input type="hidden" name={`per_kit_${n}`} value={i.per_kit} /></span>
  ));

  const card = (label: string, e: Evaluated, key: string) => (
    <Card key={key} title={`${label}: ${e.option.title}`}>
      <ul className="text-sm">
        {e.option.items.map((i, n) => {
          const p = products.find((x) => x.id === e.items[n].product_id)!;
          return (
            <li key={i.description}>{e.items[n].per_kit} × {i.description} a {brl(i.unit_price_cents)}
              {(i.variant || i.engraving) && ` (${[i.variant, i.engraving].filter(Boolean).join(", ")})`}
              {kindOf(p) !== "service" && ` · estoque: ${p.supply?.stock_quantity ?? "não informado"} · tamanho: ${p.supply?.size_label ?? "não informado"}`}</li>
          );
        })}
      </ul>
      <p className="mt-2 text-sm"><strong>{brl(e.perKitCents)}</strong> por kit · total <strong>{brl(e.option.totalCents)}</strong></p>
      <p className="text-sm">Custo interno {brl(e.option.costCents)} · margem {pct(e.option.marginBps)} (mínimo {pct(e.option.minMarginBps)})</p>
      <p className="text-sm">Previsão pelo prazo cadastrado: {date(e.option.deliveryEstimate)} ({e.option.leadDays} dias)</p>
      {!!e.unknowns.length && <p className="my-1 text-sm"><Badge tone="warn">Não prometer ao cliente</Badge> {e.unknowns.join("; ")}</p>}
      <p className="text-sm text-stone-600">Classificação: {e.criteria.join(" · ")}</p>
      {!!e.overBudgetCents && <p className="text-sm"><Badge tone="bad">Acima do orçamento</Badge> {brl(e.overBudgetCents)} no total</p>}
      {!!e.option.reasons.length && <p className="my-1 text-sm"><Badge tone="warn">Exige aprovação da gestão</Badge> {e.option.reasons.join("; ")}</p>}
      {!!e.notes.length && <ul className="mt-1 list-disc pl-5 text-sm text-stone-600">{e.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
      <p className="mt-2 text-sm"><Link className="underline" href={adjust(e.items)}>Ajustar itens</Link></p>
      <form className="mt-2 flex flex-wrap gap-2">
        <input type="hidden" name="query" value={query} />{hidden(e.items)}
        <select className={`${inputCls} max-w-xs`} name="opportunity_id" required aria-label="Oportunidade" defaultValue={sp.opportunity ?? ""}>
          <option value="">Oportunidade</option>{choices.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}
        </select>
        <input className={`${inputCls} max-w-48`} name="billed_by" required defaultValue={workspace.name} aria-label="Quem fatura" />
        <button className={ghostCls} formAction={saveKitRecommendation}>Salvar no CRM</button>
        <button className={buttonCls} formAction={quoteKit}>Criar cotação</button>
      </form>
      <details className="mt-2"><summary className="cursor-pointer text-sm">Salvar como kit (fica disponível no atendimento)</summary>
        <form action={createKit} className="mt-2 flex flex-wrap gap-2">
          {hidden(e.items)}<input type="hidden" name="tier" value={label.startsWith("Econômica") ? "economy" : label.startsWith("Premium") ? "premium" : "intermediate"} />
          <input className={`${inputCls} max-w-48`} name="name" required placeholder="Nome do kit" aria-label="Nome do kit" />
          <input className={`${inputCls} max-w-48`} name="occasion" required defaultValue={request?.purpose} placeholder="Ocasião" aria-label="Ocasião" />
          <button className={ghostCls}>Salvar kit</button>
        </form>
      </details>
    </Card>
  );

  const columns: [string, Evaluated][] = [
    ...(mine?.ok ? [["Sua escolha", mine.value] as [string, Evaluated]] : []),
    ...(built?.options.map((o) => [`${o.label}${o.recommended ? " (melhor classificada)" : ""}`, o] as [string, Evaluated]) ?? []),
  ];
  const rows: [string, (e: Evaluated) => React.ReactNode][] = [
    ["Itens", (e) => (
      <ul className="space-y-1">{e.items.map((i) => {
        const photo = products.find((p) => p.id === i.product_id)?.photos[0];
        return (
          <li key={i.product_id} className="flex items-center gap-2">
            {photo ? <img src={catalogUrl(photo)} alt="" className="h-12 w-12 rounded border object-cover" />
              : <span className="flex h-12 w-12 items-center justify-center rounded border border-dashed text-center text-xs text-stone-500">sem foto</span>}
            <span>{i.per_kit} × {nameOf(i.product_id)}</span>
          </li>
        );
      })}</ul>
    )],
    ["Por kit", (e) => brl(e.perKitCents)],
    ["Total", (e) => brl(e.option.totalCents)],
    ["Previsão", (e) => date(e.option.deliveryEstimate)],
    ["Margem", (e) => pct(e.option.marginBps)],
    ["Qualidade", (e) => (e.quality === null ? "não informada" : `${e.quality.toFixed(1).replace(".", ",")} de 5`)],
    ["Pendências", (e) => [...e.unknowns, ...e.option.reasons].join("; ") || "nenhuma"],
  ];

  const text = (name: string, label: string, mode?: "decimal") => (
    <Field label={label}><input className={inputCls} name={name} defaultValue={sp[name]} inputMode={mode} /></Field>
  );

  return (
    <>
      <PageHeader title="Configurar kit" hint="Só produtos reais do catálogo. Preço, custo, margem e prazo seguem as mesmas regras das cotações.">
        <Link className={ghostCls} href="/kits">Kits salvos</Link>
      </PageHeader>
      <Flash params={{ ok: sp.ok, erro: problem || sp.erro }} />
      <form className="space-y-4">
        {sp.opportunity && <input type="hidden" name="opportunity" value={sp.opportunity} />}
        <Card title="Pedido">
          <div className="grid gap-3 sm:grid-cols-3">
            {text("purpose", "Evento ou finalidade")}
            {text("audience", "Público")}
            <Field label="Número de kits"><input className={inputCls} name="quantity" type="number" min={1} required defaultValue={sp.quantity} /></Field>
            {text("budget_unit", "Orçamento por kit", "decimal")}
            {text("budget_total", "Orçamento total", "decimal")}
            <Field label="Data de entrega"><input className={inputCls} name="needed_by" type="date" defaultValue={sp.needed_by} /></Field>
            {text("delivery_place", "Local de entrega (cidade ou região)")}
            <Field label="Categoria"><select className={inputCls} name="category" defaultValue={sp.category ?? ""}>
              <option value="">Combinar categorias</option>{categories?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
            <Field label="Itens por kit"><input className={inputCls} name="size" type="number" min={1} max={MAX_ITEMS} defaultValue={sp.size ?? "3"} /></Field>
            {text("engraving", "Personalização (gravação)")}
            {text("variant", "Preferência de variante")}
            {([["packaging_item", "packaging", "Embalagem (item do catálogo)"], ["service_item", "service", "Serviço ou montagem"]] as const).map(([name, kind, label]) => (
              <Field key={name} label={label}><select className={inputCls} name={name} defaultValue={sp[name] ?? ""}>
                <option value="">Não informado</option>{products.filter((p) => p.available && kindOf(p) === kind).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select></Field>
            ))}
            {text("freight", "Frete cobrado", "decimal")}
            {text("engraving_cost", "Custo de gravação (total)", "decimal")}
            {text("packaging_cost", "Custo de embalagem (total)", "decimal")}
            {text("freight_cost", "Custo de frete (total)", "decimal")}
          </div>
        </Card>
        <Card title="Itens da sua configuração (opcional)">
          <div className="space-y-2">
            {Array.from({ length: MAX_ITEMS }, (_, i) => (
              <div key={`${i}-${sp[`item_${i}`] ?? ""}`} className="flex gap-2">
                <select className={inputCls} name={`item_${i}`} defaultValue={sp[`item_${i}`] ?? ""} aria-label={`Produto ${i + 1}`}>
                  <option value="">Sem item</option>{products.filter((p) => p.available).map((p) => <option key={p.id} value={p.id}>{p.name}{kindOf(p) !== "product" && ` (${KINDS[kindOf(p)]})`}</option>)}
                </select>
                <input className={`${inputCls} max-w-28`} name={`qty_${i}`} type="number" min={1} defaultValue={sp[`qty_${i}`] ?? "1"} aria-label={`Unidades do produto ${i + 1} por kit`} />
              </div>
            ))}
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button className={buttonCls}>Calcular opções</button>
            {aiConfigured(aiDeps(workspace.id)) && <button className={ghostCls} name="ia" value="1">Calcular e pedir opinião da IA</button>}
          </div>
        </Card>
      </form>

      {built && (
        <div className="mt-4 space-y-3">
          {built.notes.map((n) => <p key={n} className="rounded-md bg-amber-50 p-3 text-sm">{n}</p>)}
          {request?.deliveryPlace && <p className="text-sm">Entrega em {request.deliveryPlace}. O local fica na recomendação (visível na cotação) e não altera frete nem prazo: confira os dois.</p>}
          {opinion && ("notice" in opinion ? <p className="rounded-md bg-amber-50 p-3 text-sm">{opinion.notice}</p> : (
            <Card title="Ordem sugerida pela IA">
              <ol className="list-decimal pl-5 text-sm">
                {opinion.ranking.map(({ index, reason }) => (
                  <li key={index}><strong>{built.options[index].label}: {built.options[index].option.title}</strong>{reason && `. ${reason}`}</li>
                ))}
              </ol>
              <p className="mt-2 text-sm text-stone-600">Opinião para apoiar a escolha. Itens, preços, custos, prazos e a classificação continuam sendo os do motor.</p>
            </Card>
          ))}
          {columns.length > 1 && (
            <Card title="Comparação">
              <div className="overflow-x-auto">
                <table className="w-full min-w-max text-left text-sm">
                  <thead><tr><th scope="col"><span className="sr-only">Critério</span></th>{columns.map(([label, e]) => <th scope="col" key={label} className="p-2">{label}: {e.option.title}</th>)}</tr></thead>
                  <tbody>{rows.map(([name, cell]) => (
                    <tr key={name} className="border-t align-top"><th scope="row" className="p-2 font-medium">{name}</th>{columns.map(([label, e]) => <td key={label} className="max-w-64 p-2">{cell(e)}</td>)}</tr>
                  ))}</tbody>
                </table>
              </div>
            </Card>
          )}
          <div className="grid gap-3 md:grid-cols-2">
            {mine && (mine.ok ? card("Sua escolha", mine.value, "mine")
              : <Empty>Sua configuração ({custom.map((i) => nameOf(i.product_id)).join(", ")}): {mine.problems.join(", ")}</Empty>)}
            {built.options.map((o) => card(`${o.label}${o.recommended ? " (melhor classificada)" : ""}`, o, o.option.key + o.option.title))}
            {built.alternatives.map((o, n) => card("Alternativa fora do orçamento", o, `alt${n}`))}
          </div>
          {!!built.excluded.length && (
            <Card title="Fora das opções">
              <ul className="text-sm">{built.excluded.map((e, i) => <li key={i}>{e.title}: {e.problems.join(", ")}</li>)}</ul>
            </Card>
          )}
        </div>
      )}
      {metrics && (
        <div className="mt-4">
          <Card title="Recomendações e vendas">
            <p className="text-sm">{metrics.recommended} recomendação(ões) salvas, {metrics.quoted} viraram orçamento, {metrics.sold} venda(s) aceita(s).</p>
            {!!metrics.sold && (
              <p className="text-sm">Aceitação {pct(metrics.acceptanceBps ?? 0)} · ticket {brl(metrics.ticketCents ?? 0)} · {metrics.itemsPerOrder?.toFixed(1)} itens por pedido
                · margem {metrics.marginBps === null ? "sem custo" : pct(metrics.marginBps)} · {metrics.repeatCustomers} cliente(s) com recompra de kit
                {metrics.repurchaseBps !== null && ` (${pct(metrics.repurchaseBps)} das empresas compradoras)`}</p>
            )}
            {!!metrics.combos.length && <ul className="list-disc pl-5 text-sm">{metrics.combos.map(([name, n]) => <li key={name}>{name}: {n} venda(s)</li>)}</ul>}
          </Card>
        </div>
      )}
    </>
  );
}
