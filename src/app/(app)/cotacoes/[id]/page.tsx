import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, buttonCls, Card, Field, Flash, ghostCls, inputCls, PageHeader, Table } from "@/components/ui";
import { MemoryContext } from "@/components/memory-context";
import { Trail } from "@/components/trail";
import { requireContext } from "@/lib/auth";
import { brl, date, today } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { memoryForOpportunities } from "@/modules/companies/memory-context";
import { ENTRY_LABEL, realizedMargin } from "@/modules/production/finance";
import { artReleases } from "@/modules/sales/art";
import { aiDeps } from "@/modules/ai/service";
import { activeSkill } from "@/modules/skills/active";
import { PROPOSAL_SKILL, proposalSkillKey } from "@/modules/sales/proposal-skill";
import { loadCatalog } from "@/modules/kits/catalog";
import { kindOf } from "@/modules/kits/rules";
import { approvalReasons, stockWarnings } from "@/modules/sales/briefing";
import { COST_FIELDS, fingerprint, maxDiscountCents, priceQuote, publicItems, type Costs } from "@/modules/sales/pricing";
import { breaches, policiesFor, policyFloor } from "@/modules/sales/margin-policy";
import { marginFloor } from "@/modules/sales/quoting";
import { addEntry, approveMargin, createOrder, createProposalLink, newVersion, publishVersion, revokeLink, saveDraft, suggestProposalText } from "../actions";
import { LinkButton } from "../link-button";

const reais = (cents: number | undefined) => (cents ? (cents / 100).toFixed(2).replace(".", ",") : "");

export default async function Quote({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { supabase, workspace, role } = await requireContext([...COMMERCIAL, "finance"]);
  const { id } = await params;
  const { data: quote } = await supabase.from("quotes").select("id,number,billed_by,opportunity_id,opportunities(title)").eq("workspace_id", workspace.id).eq("id", id).maybeSingle();
  if (!quote) notFound();
  const [{ data: versions }, { data: links }, { data: arts }, { data: entries }, { data: partners }] = await Promise.all([
    supabase.from("quote_versions").select("*").eq("workspace_id", workspace.id).eq("quote_id", id).order("version", { ascending: false }),
    supabase.from("proposal_links").select("id,created_at,expires_at,revoked_at").eq("workspace_id", workspace.id).eq("quote_id", id).order("created_at", { ascending: false }),
    supabase.from("art_versions").select("*").eq("workspace_id", workspace.id).eq("quote_id", id).order("version", { ascending: false }),
    supabase.from("finance_entries").select("*").eq("workspace_id", workspace.id).eq("quote_id", id).order("occurred_on"),
    supabase.from("partners").select("id,name").eq("workspace_id", workspace.id).order("name"),
  ]);
  const current = versions?.[0];
  if (!current) notFound();
  const ids = versions!.map((v) => v.id);
  const [{ data: costs }, { data: decisions }, { data: orders }] = await Promise.all([
    supabase.from("quote_version_costs").select("*").eq("workspace_id", workspace.id).eq("quote_version_id", current.id).maybeSingle(),
    supabase.from("proposal_decisions").select("quote_version_id,decision,decided_by_name,comment,decided_at").eq("workspace_id", workspace.id).in("quote_version_id", ids),
    supabase.from("production_orders").select("id,status").eq("workspace_id", workspace.id).in("quote_version_id", ids),
  ]);
  const manager = role === "owner" || role === "commercial_manager";
  const sold = versions!.find((v) => v.status === "approved");
  const { data: soldCosts } = sold
    ? await supabase.from("quote_version_costs").select("*").eq("workspace_id", workspace.id).eq("quote_version_id", sold.id).maybeSingle()
    : { data: null };
  const real = sold ? realizedMargin(Number(sold.total_cents), entries ?? [],
    soldCosts ? COST_FIELDS.reduce((s, [k]) => s + Number(soldCosts[k]), 0) : 0) : null;
  // Local pedido no configurador de kits: lido da recomendação, que a anonimização limpa.
  const { data: kitBrief } = await supabase.from("kit_recommendations").select("brief").eq("workspace_id", workspace.id)
    .eq("quote_id", id).limit(1);
  const deliveryPlace = (kitBrief?.[0]?.brief as { deliveryPlace?: string } | undefined)?.deliveryPlace;
  const sales = role !== "finance";
  const memory = sales ? (await memoryForOpportunities(supabase, workspace.id, [quote.opportunity_id], "proposal", today(workspace.timezone)))
    .get(quote.opportunity_id) : undefined;
  const draft = current.status === "draft" && sales;
  const ai = aiDeps(workspace.id);
  const proposalSkill = sales && ai.apiKey && ai.model ? await activeSkill(supabase, workspace.id, PROPOSAL_SKILL) : null;
  const suggestion = proposalSkill
    ? (await supabase.from("agent_tasks").select("id").eq("workspace_id", workspace.id)
        .eq("dedupe_key", proposalSkillKey(current.id, proposalSkill.versionId, current)).maybeSingle()).data : null;
  const items = publicItems(current.items);
  // Antes de confirmar o insumo, quem publica vê o que está cadastrado para cada produto vinculado.
  const linked = new Set((current.items as { product_id?: string }[]).map((i) => i.product_id));
  const catalog = draft ? await loadCatalog(supabase, workspace.id) : [];
  const shortages = stockWarnings(current.items as { product_id?: string; quantity: number }[], catalog);
  const stockLines = draft ? catalog.filter((p) => linked.has(p.id) && kindOf(p) !== "service")
    .map((p) => `${p.name}: estoque ${p.supply?.stock_quantity ?? "não informado"} · tamanho ${p.supply?.size_label ?? "não informado"}`) : [];
  const rows = draft ? items.length + 3 : items.length;
  const floor = await marginFloor(supabase, workspace.id, items, workspace.commercial_rules.min_margin_bps, costs?.min_margin_bps, id);
  const priced = costs ? priceQuote({ items, freightCents: current.freight_cents, discountCents: current.discount_cents, costs: costs as Costs, minMarginBps: floor }) : null;
  const matched = await policiesFor(supabase, workspace.id, id, items);
  const rule = priced ? breaches(matched, priced) : null;
  const pending: string[] = costs?.pending_costs ?? [];
  // Outros diretos na tela é só a parte digitada; a taxa calculada é somada de novo ao salvar.
  const fee = Number(costs?.fee_cents ?? 0);
  const costValue = (k: keyof Costs) => !costs || pending.includes(k) ? ""
    : ((Number(costs[k]) - (k === "other_direct_cents" ? fee : 0)) / 100).toFixed(2).replace(".", ",");
  const maxDiscount = priced && !pending.length ? maxDiscountCents({
    subtotal: priced.subtotal, freightCents: current.freight_cents, costCents: priced.cost - fee,
    feeBps: workspace.commercial_rules.fee_bps, minMarginBps: policyFloor(floor, matched),
  }) : null;
  const belowFloor = !!priced && (priced.total === 0 || priced.marginBps < floor || pending.length > 0);
  // Mesma conta feita ao publicar, para a gestão ver o que está aprovando.
  const reasons = priced && current.status === "draft" ? approvalReasons({
    priced, pending,
    minMarginBps: floor, deliveryEstimate: current.delivery_estimate, neededBy: costs.needed_by, leadDays: costs.lead_days,
    today: today(workspace.timezone, new Date(current.created_at)),
  }) : [];
  if (rule && current.status === "draft") reasons.push(rule.reason);
  const activeOrder = orders?.find((o) => o.status !== "cancelled");
  const approvedVersion = versions!.find((v) => v.status === "approved");
  const approvedArt = arts?.find((a) => a.status === "approved");
  const staleArt = !!approvedVersion && !!approvedArt && !artReleases(approvedArt, approvedVersion, versions!);
  const approved = !!approvedVersion && !!approvedArt && !staleArt;
  const hidden = <><input type="hidden" name="quote_id" value={id} /><input type="hidden" name="version_id" value={current.id} /></>;

  return (
    <>
      <PageHeader title={`Orçamento ${quote.number}`} hint={`${(quote.opportunities as unknown as { title: string } | null)?.title ?? ""}. Faturamento: ${quote.billed_by}`}>
        <Badge tone={current.status === "approved" ? "good" : "neutral"}>Versão {current.version}</Badge>
      </PageHeader>
      <Flash params={await searchParams} />
      <Trail db={supabase} ws={workspace.id} role={role} opportunityId={quote.opportunity_id} here={`/cotacoes/${quote.id}`} />
      {shortages.length > 0 && (
        <div role="alert" className="mb-4 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm">
          <Badge tone="warn">estoque insuficiente</Badge> O rascunho tem preço, mas o estoque informado não cobre o pedido.
          Confirme com o fornecedor ou ajuste a quantidade antes de publicar.
          <ul className="mt-1 list-disc pl-5">{shortages.map((s) => <li key={s}>{s}</li>)}</ul>
        </div>
      )}
      <div className="grid grid-cols-1 gap-4">
        {memory && <Card title="Memória da empresa"><MemoryContext memory={memory} /></Card>}
        <Card title={draft ? "Rascunho" : "Versão vigente"}>
          {/* key recarrega os valores padrão quando muda a versão */}
          <form key={current.id} action={saveDraft} className="space-y-4">
            {hidden}<input type="hidden" name="rows" value={rows} />
            <fieldset disabled={!draft} className="min-w-0 space-y-4">
              {/* A chave acompanha o item gravado: linha que muda de posição não leva o vínculo de outra. */}
              {Array.from({ length: rows }, (_, i) => (
                <div key={`${i}:${JSON.stringify(items[i] ?? null)}`} className="grid grid-cols-1 gap-2 border-b border-stone-100 pb-2 sm:grid-cols-6">
                  {items[i]?.product_id && <input type="hidden" name={`item_product_${i}`} value={items[i].product_id} />}
                  <input className={`${inputCls} sm:col-span-2`} name={`item_desc_${i}`} defaultValue={items[i]?.description} placeholder="Item" aria-label={`Item ${i + 1}`} />
                  <input className={inputCls} name={`item_variant_${i}`} defaultValue={items[i]?.variant} placeholder="Variante" aria-label="Variante" />
                  <input className={inputCls} name={`item_engraving_${i}`} defaultValue={items[i]?.engraving} placeholder="Gravação" aria-label="Gravação" />
                  <input className={inputCls} name={`item_qty_${i}`} defaultValue={items[i]?.quantity} type="number" min={1} placeholder="Qtd." aria-label="Quantidade" />
                  <input className={inputCls} name={`item_price_${i}`} defaultValue={reais(items[i]?.unit_price_cents)} inputMode="decimal" placeholder="Preço unit." aria-label="Preço unitário" />
                </div>
              ))}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                <Field label="Frete cobrado"><input className={inputCls} name="freight" defaultValue={reais(current.freight_cents)} inputMode="decimal" /></Field>
                <Field label="Desconto"><input className={inputCls} name="discount" defaultValue={reais(current.discount_cents)} inputMode="decimal" /></Field>
                <Field label="Validade"><input className={inputCls} type="date" name="valid_until" defaultValue={current.valid_until} required /></Field>
                <Field label="Previsão de entrega"><input className={inputCls} type="date" name="delivery_estimate" defaultValue={current.delivery_estimate ?? ""} /></Field>
              </div>
              <Field label="Escopo e condições (o cliente vê)"><textarea className={inputCls} name="scope" rows={3} defaultValue={current.scope ?? ""} /></Field>
              <p className="text-sm font-medium">Custos totais (internos, o cliente não vê). Vazio fica pendente; digite 0 quando não houver.</p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-5">
                {COST_FIELDS.map(([k, label]) => <Field key={k} label={label}><input className={inputCls} name={k} defaultValue={costValue(k)} inputMode="decimal" /></Field>)}
              </div>
            </fieldset>
            <p className="text-sm">Total: <strong>{brl(current.total_cents)}</strong>{costs && <> · Margem: {(costs.margin_bps / 100).toFixed(1)}% (mínimo {(floor / 100).toFixed(1)}%)</>}
              {current.needs_margin_approval && <> <Badge tone={current.margin_approved_by ? "good" : "warn"}>{current.margin_approved_by ? "Aprovada pela gestão" : "Exige aprovação da gestão"}</Badge></>}</p>
            {priced && !pending.length && (
              <p className="text-sm">Contribuição (preço menos custo variável): {brl(priced.contribution)}
                {priced.markupBps !== null && <> · Markup sobre o custo: {(priced.markupBps / 100).toFixed(1)}%</>}
                {fee > 0 && <> · Tributos e taxas no custo: {brl(fee)}</>}
                {" · "}Desconto máximo sem exceção: {maxDiscount === null ? "nenhum" : brl(maxDiscount)}</p>
            )}
            {!!reasons.length && <p className="text-sm text-amber-900">Motivo da exceção: {reasons.join("; ")}.</p>}
            {costs?.needed_by && <p className="text-sm">Data pedida no briefing: {date(costs.needed_by)}</p>}
            {draft && <button className={buttonCls}>Salvar rascunho</button>}
          </form>
          {draft && (
            <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-stone-200 pt-3">
              {manager && current.needs_margin_approval && !current.margin_approved_by && (role === "owner" || (!belowFloor && rule?.approver !== "owner")) && (
                <form action={approveMargin} className="flex flex-wrap gap-2">
                  {hidden}<input type="hidden" name="fingerprint" value={fingerprint(current, costs)} />
                  <input className={`${inputCls} max-w-xs`} name="justification" required minLength={10} maxLength={500} placeholder="Justificativa da exceção" aria-label="Justificativa da exceção" />
                  <button className={ghostCls}>Aprovar exceção (margem ou prazo)</button>
                </form>
              )}
              {!!stockLines.length && (
                <ul className="w-full text-sm" aria-label="Estoque e tamanho cadastrados">{stockLines.map((l) => <li key={l}>{l}</li>)}</ul>
              )}
              <form action={publishVersion} className="flex flex-wrap items-center gap-3">
                {hidden}
                <label className="text-sm"><input type="checkbox" name="supply_confirmed" required /> Confirmei insumo, personalização e prazo</label>
                <button className={buttonCls}>Publicar versão salva</button>
              </form>
            </div>
          )}
          {!draft && sales && current.status !== "draft" && <form action={newVersion} className="mt-3">{hidden}<button className={ghostCls}>Alterar (criar nova versão)</button></form>}
        </Card>

        {proposalSkill && (
          <Card title="Texto sugerido e revisão">
            <p className="mb-2 text-sm text-stone-600">Skill {proposalSkill.name} v{proposalSkill.number}. A sugestão não altera a proposta: copie o que quiser para o escopo.</p>
            {suggestion ? <Link className="text-sm underline" href={`/agentes/${suggestion.id}`}>Ver a sugestão desta versão</Link>
              : <form action={suggestProposalText}>{hidden}<button className={ghostCls}>Sugerir texto da v{current.version}</button></form>}
          </Card>
        )}

        <Card title="Versões e respostas">
          <ul className="space-y-1 text-sm">
            {versions!.map((v) => {
              const d = decisions?.find((x) => x.quote_version_id === v.id);
              return <li key={v.id}>v{v.version}: {brl(v.total_cents)}, {v.status}{d && ` · ${d.decided_by_name} em ${date(d.decided_at, workspace.timezone)}${d.comment ? `: ${d.comment}` : ""}`}</li>;
            })}
          </ul>
        </Card>

        {sales && (
          <Card title="Link da proposta">
            {versions!.some((v) => v.published_at) ? <LinkButton action={createProposalLink} hidden={{ quote_id: id }} label="Gerar link (até 15 dias ou o fim da validade)" /> : <p className="text-sm">Publique uma versão primeiro.</p>}
            <ul className="mt-3 space-y-2 text-sm">
              {links?.map((l) => (
                <li key={l.id} className="flex flex-wrap items-center gap-2">
                  Criado em {date(l.created_at, workspace.timezone)}, expira em {date(l.expires_at, workspace.timezone)}
                  {l.revoked_at ? <Badge tone="bad">Revogado</Badge> : <form action={revokeLink}><input type="hidden" name="quote_id" value={id} /><input type="hidden" name="id" value={l.id} /><button className={ghostCls}>Revogar</button></form>}
                </li>
              ))}
            </ul>
          </Card>
        )}

        <Card title="Arte e produção">
          <p className="text-sm">{arts?.[0] ? `Arte v${arts[0].version}: ${arts[0].status}` : "Sem arte."} {sales && <Link className="underline" href={`/artes/${id}`}>Gerenciar arte</Link>}</p>
          {staleArt && !activeOrder && <p className="my-2 bg-amber-100 p-3 text-sm">A arte aprovada é de itens diferentes dos da proposta. Envie a arte novamente e peça nova aprovação.</p>}
          {activeOrder ? <Link className="underline" href={`/producao/${activeOrder.id}`}>Ver ordem de produção</Link>
            : manager && approved ? (
              <form action={createOrder} className="mt-3 grid gap-3 sm:grid-cols-2">
                <input type="hidden" name="quote_id" value={id} />
                <Field label="Parceiro fabricante"><select className={inputCls} name="partner_id"><option value="">Produção própria</option>{partners?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
                <Field label="Prazo"><input className={inputCls} type="date" name="due_on" /></Field>
                <Field label="Entrega (o parceiro vê)"><input className={inputCls} name="delivery" /></Field>
                <Field label="Instruções (o parceiro vê)"><input className={inputCls} name="instructions" /></Field>
                <button className={buttonCls}>Criar ordem de produção</button>
              </form>
            ) : <p className="text-sm text-stone-600">A ordem é criada pela gestão após proposta e arte aprovadas.</p>}
        </Card>

        {(manager || role === "finance") && (
          <Card title="Financeiro">
            {deliveryPlace && <p className="mb-2 text-sm">Local de entrega informado no kit: {deliveryPlace}</p>}
            <Table head={["Data", "Tipo", "Valor", "Observação"]}>
              {entries?.map((e) => <tr key={e.id}><td>{date(e.occurred_on)}</td><td>{ENTRY_LABEL[e.kind as keyof typeof ENTRY_LABEL]}</td><td>{brl(e.amount_cents)}</td><td>{e.note}{e.due_on && ` (vence em ${date(e.due_on)})`}</td></tr>)}
            </Table>
            <p className="mt-2 text-sm">Margem realizada: {!real ? "não informada (exige versão aprovada e custo realizado lançado)"
              : real.partial ? `parcial: custo lançado (${brl(real.costCents)}) abaixo do previsto`
              : <><strong>{(real.marginBps / 100).toFixed(1).replace(".", ",")}%</strong> ({brl(real.marginCents)} sobre {brl(real.netCents)} líquidos, custo realizado {brl(real.costCents)})</>}</p>
            {(role === "owner" || role === "finance") && (
              <form action={addEntry} className="mt-3 flex flex-wrap gap-2">
                <input type="hidden" name="quote_id" value={id} />
                <select className={`${inputCls} max-w-48`} name="kind" aria-label="Tipo">{Object.entries(ENTRY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
                <input className={`${inputCls} max-w-40`} name="amount" required inputMode="decimal" placeholder="Valor" aria-label="Valor" />
                <input className={`${inputCls} max-w-40`} name="occurred_on" type="date" aria-label="Data" />
                <label className="flex items-center gap-2 text-sm">Vencimento (só faturado)<input className={`${inputCls} max-w-40`} name="due_on" type="date" /></label>
                <input className={`${inputCls} max-w-xs`} name="note" placeholder="Observação" aria-label="Observação" />
                <button className={buttonCls}>Lançar</button>
              </form>
            )}
          </Card>
        )}
      </div>
    </>
  );
}
