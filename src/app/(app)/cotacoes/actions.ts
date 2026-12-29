"use server";
import { adminClient } from "@/lib/supabase/admin";
import { redirect } from "next/navigation";
import { requireContext } from "@/lib/auth";
import { appUrl } from "@/lib/env";
import { done, fail } from "@/lib/flash";
import { today } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { opportunityBlocked } from "@/modules/crm/protection";
import { audit } from "@/modules/crm/server";
import { advanceStage } from "@/modules/crm/service";
import { ENTRY_LABEL } from "@/modules/production/finance";
import { productionSpec } from "@/modules/production/flow";
import { loadCatalog } from "@/modules/kits/catalog";
import { optionalCents } from "@/modules/kits/enrich";
import { artReleases } from "@/modules/sales/art";
import { aiDeps } from "@/modules/ai/service";
import { requestProposalText } from "@/modules/sales/proposal-skill";
import { approvalReasons, isOption, kitOption, productOption, type Briefing, type Kit } from "@/modules/sales/briefing";
import { suggestException } from "@/modules/sales/exception-suggestion";
import { APPROVER_LABEL, breaches, policiesFor } from "@/modules/sales/margin-policy";
import { createOptionVersion, marginFloor, sameSupply, writeCosts } from "@/modules/sales/quoting";
import { reviseOrigins, type Origins } from "@/modules/sales/origins";
import { followProposal, issueLink } from "@/modules/sales/proposal-link";
import { copyExternalLogo } from "@/modules/sales/proposal-logo";
import { must, text } from "@/modules/sales/db";
import { addDays, COST_FIELDS, fingerprint, forecastDays, money, parseCosts, parseItems, priceQuote, publicItems, withFee, type Costs, type Item } from "@/modules/sales/pricing";

const MANAGERS = ["owner", "commercial_manager"] as const;
const STALE_ART = "A arte aprovada é de itens diferentes dos da proposta. Envie a arte novamente e peça nova aprovação.";

/** O orçamento ou link já está gravado: nem a criação do cliente admin pode derrubar a ação. */
async function advanceFunnel(db: Parameters<typeof advanceStage>[0], workspaceId: string, opportunityId: string, stage: string) {
  try {
    await advanceStage(db, adminClient(), workspaceId, opportunityId, stage);
  } catch (e) {
    console.error("avanço do funil", stage, (e as Error).message);
  }
}

/** Pede à Skill vigente o texto e a revisão da proposta. O resultado fica na tarefa; a cotação não muda. */
export async function suggestProposalText(form: FormData) {
  const { workspace, user } = await requireContext(COMMERCIAL);
  const back = `/cotacoes/${text(form, "quote_id")}`;
  const ai = aiDeps(workspace.id);
  if (!ai.apiKey || !ai.model) fail(back, "IA não configurada.");
  const task = await requestProposalText(adminClient(), workspace.id, text(form, "version_id"), user.id).catch((e: Error) => e);
  if (task instanceof Error) fail(back, task.message);
  redirect(`/agentes/${(task as { id: string }).id}`);
}

export async function createQuote(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const opportunityId = text(form, "opportunity_id");
  const billedBy = text(form, "billed_by");
  if (!opportunityId || !billedBy) fail("/cotacoes", "Escolha a oportunidade e informe quem fatura.");
  if (await opportunityBlocked(supabase, workspace.id, opportunityId)) fail("/cotacoes", "Carteira protegida: cotação bloqueada até a gestão liberar.");
  const [quote] = await must(supabase.from("quotes")
    .insert({ workspace_id: workspace.id, opportunity_id: opportunityId, billed_by: billedBy }).select("id"), "/cotacoes");
  const start = today(workspace.timezone);
  const rules = workspace.commercial_rules;
  // Pedido vindo do site já entra como primeira linha, sem preço.
  const { data: request } = await supabase.from("quote_requests").select("quantity, products(id,name)")
    .eq("workspace_id", workspace.id).eq("opportunity_id", opportunityId).order("created_at", { ascending: false }).limit(1).maybeSingle();
  const product = request?.products as unknown as { id: string; name: string } | null | undefined;
  const items: Item[] = product ? [{ description: product.name, product_id: product.id, variant: "", engraving: "", quantity: request?.quantity ?? 1, unit_price_cents: 0 }] : [];
  await must(supabase.from("quote_versions").insert({
    workspace_id: workspace.id, quote_id: quote.id, version: 1, items,
    valid_until: addDays(start, rules.quote_days ?? 2), delivery_estimate: addDays(start, forecastDays(rules)), needs_margin_approval: true,
  }).select("id"), "/cotacoes");
  await advanceFunnel(supabase, workspace.id, opportunityId, "Cotação");
  redirect(`/cotacoes/${quote.id}`);
}

/** Opção do briefing -> rascunho. O navegador só manda identificadores; o servidor recalcula tudo. */
export async function generateQuote(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const query = text(form, "query");
  const back = `/cotacoes/gerar?${query}`;
  const opportunityId = text(form, "opportunity_id");
  const billedBy = text(form, "billed_by");
  const quantity = Number(text(form, "quantity"));
  if (!opportunityId || !billedBy) fail(back, "Escolha a oportunidade e informe quem fatura.");
  if (!Number.isInteger(quantity) || quantity < 1) fail(back, "Quantidade inválida.");
  if (await opportunityBlocked(supabase, workspace.id, opportunityId)) fail(back, "Carteira protegida: cotação bloqueada até a gestão liberar.");
  let briefing: Briefing;
  try {
    briefing = {
      quantity, today: today(workspace.timezone), neededBy: text(form, "needed_by") || null, rules: workspace.commercial_rules,
      extras: {
        freightCents: money(text(form, "freight"), "frete"), discountCents: money(text(form, "discount"), "desconto"),
        engravingCostCents: optionalCents(text(form, "engraving_cost"), "custo de gravação"),
        packagingCostCents: optionalCents(text(form, "packaging_cost"), "custo de embalagem"),
        freightCostCents: optionalCents(text(form, "freight_cost"), "custo de frete"),
      },
    };
  } catch (e) {
    return fail(back, (e as Error).message);
  }
  const products = await loadCatalog(supabase, workspace.id);
  const refId = text(form, "ref_id");
  let option;
  try {
    if (text(form, "kind") === "kit") {
      const { data: kit } = await supabase.from("kits").select("id,name,occasion,tier,items,active")
        .eq("workspace_id", workspace.id).eq("id", refId).maybeSingle();
      option = kit?.active ? kitOption(kit as Kit, products, briefing, "") : undefined;
    } else {
      const product = products.find((p) => p.id === refId);
      option = product ? productOption(product, briefing, "", { engraving: text(form, "engraving"), variant: text(form, "variant") }) : undefined;
    }
  } catch (e) {
    return fail(back, (e as Error).message);
  }
  if (!option) return fail(back, "Produto ou kit não encontrado.");
  if (!isOption(option)) return fail(back, `${option.title}: ${option.problems.join(", ")}.`);
  const result = await createOptionVersion(supabase, {
    workspaceId: workspace.id, opportunityId, billedBy, option, neededBy: briefing.neededBy,
    freightCents: briefing.extras.freightCents, discountCents: briefing.extras.discountCents,
    today: briefing.today, quoteDays: workspace.commercial_rules.quote_days ?? 2,
  });
  if ("error" in result) return fail(result.quoteId ? `/cotacoes/${result.quoteId}` : back, result.error);
  await advanceFunnel(supabase, workspace.id, opportunityId, "Cotação");
  const partial = option.missingCosts.length ? ` Margem parcial: custo de ${option.missingCosts.join(", ")} não informado (contado como zero).` : "";
  done(`/cotacoes/${result.quoteId}`, `Rascunho gerado. Confira insumo, prazo e custos antes de publicar.${partial}`);
}

export async function saveDraft(form: FormData) {
  const { supabase, workspace, role } = await requireContext(COMMERCIAL);
  const quoteId = text(form, "quote_id");
  const versionId = text(form, "version_id");
  const back = `/cotacoes/${quoteId}`;
  const { data: version } = await supabase.from("quote_versions").select("status,margin_approved_by,created_at,items,freight_cents,discount_cents")
    .eq("workspace_id", workspace.id).eq("id", versionId).eq("quote_id", quoteId).single();
  if (version?.status !== "draft") fail(back, "Só rascunhos podem ser editados. Crie uma nova versão.");
  // Alterar números invalida a aprovação de margem; só a gestão consegue removê-la.
  if (version!.margin_approved_by && role !== "owner" && role !== "commercial_manager") {
    fail(back, "A margem deste rascunho já foi aprovada. Peça à gestão para alterar.");
  }
  const { data: stored } = await supabase.from("quote_version_costs").select("*")
    .eq("workspace_id", workspace.id).eq("quote_version_id", versionId).maybeSingle();
  let priced: ReturnType<typeof priceQuote>, items: Item[], costs: Costs, freight: number, discount: number, minMarginBps: number;
  let pending: string[], fee: number, rule: ReturnType<typeof breaches> = null;
  try {
    items = parseItems((n) => text(form, n), Number(text(form, "rows")) || 0);
    freight = money(text(form, "freight"), "frete");
    discount = money(text(form, "discount"), "desconto");
    const manual = parseCosts((n) => text(form, n));
    pending = manual.pending;
    const gross = items.reduce((s, i) => s + i.quantity * i.unit_price_cents, 0) + freight - discount;
    ({ costs, fee } = withFee(manual.costs, Math.max(0, gross), workspace.commercial_rules.fee_bps));
    minMarginBps = await marginFloor(supabase, workspace.id, items, workspace.commercial_rules.min_margin_bps, stored?.min_margin_bps, quoteId);
    priced = priceQuote({ items, freightCents: freight, discountCents: discount, costs, minMarginBps });
    rule = breaches(await policiesFor(supabase, workspace.id, quoteId, items), priced);
  } catch (e) {
    return fail(back, (e as Error).message);
  }
  const validUntil = text(form, "valid_until");
  if (!validUntil) fail(back, "Informe a validade.");
  const reasons = approvalReasons({
    priced, minMarginBps, pending, deliveryEstimate: text(form, "delivery_estimate") || null,
    neededBy: stored?.needed_by, leadDays: stored?.lead_days, today: today(workspace.timezone, new Date(version!.created_at)),
  });
  await must(supabase.from("quote_versions").update({
    items, freight_cents: freight, discount_cents: discount, total_cents: priced.total, scope: text(form, "scope") || null,
    delivery_estimate: text(form, "delivery_estimate") || null, valid_until: validUntil,
    needs_margin_approval: reasons.length > 0 || !!rule, margin_approved_by: null,
  }).eq("workspace_id", workspace.id).eq("id", versionId).select("id"), back);
  const sameAsStored = !!stored && sameSupply(version!.items, items, stored, costs, fee);
  // Valores digitados (sem a taxa calculada em "outros diretos"); custo vazio não entra.
  const typed = (c: Record<string, unknown>, taxed: number, skip: string[], charged: number, off: number) => ({
    ...Object.fromEntries(COST_FIELDS.filter(([k]) => !skip.includes(k))
      .map(([k]) => [k, Number(c[k]) - (k === "other_direct_cents" ? taxed : 0)])),
    freight_cents: charged, discount_cents: off,
  });
  const origins = reviseOrigins(
    { items: publicItems(version!.items), values: stored
      ? typed(stored, Number(stored.fee_cents ?? 0), stored.pending_costs ?? [], Number(version!.freight_cents), Number(version!.discount_cents))
      : { freight_cents: Number(version!.freight_cents), discount_cents: Number(version!.discount_cents) } },
    stored?.value_origins as Origins | null | undefined,
    { items: publicItems(items), values: typed(costs, fee, pending, freight, discount) },
    sameAsStored,
  );
  const { error } = await writeCosts(supabase, {
    value_origins: origins,
    quote_version_id: versionId, workspace_id: workspace.id, ...costs, margin_bps: priced.marginBps,
    pending_costs: pending, fee_cents: fee, floor_bps: minMarginBps,
    // Itens ou custos do catálogo mudados à mão: a origem por fornecedor deixa de valer.
    ...(stored?.cost_sources && !sameAsStored ? { cost_sources: null } : {}),
  }, "upsert");
  if (error) fail(back, error.message);
  done(back, "Rascunho salvo.");
}

export async function approveMargin(form: FormData) {
  const { supabase, workspace, user, role } = await requireContext(MANAGERS);
  const back = `/cotacoes/${text(form, "quote_id")}`;
  const versionId = text(form, "version_id");
  const justification = text(form, "justification").trim();
  if (justification.length < 10) fail(back, "Justifique a exceção com pelo menos 10 caracteres.");
  const [{ data: v }, { data: costs }] = await Promise.all([
    supabase.from("quote_versions").select("quote_id,status,items,freight_cents,discount_cents,delivery_estimate,created_at")
      .eq("workspace_id", workspace.id).eq("id", versionId).maybeSingle(),
    supabase.from("quote_version_costs").select("*").eq("workspace_id", workspace.id).eq("quote_version_id", versionId).maybeSingle(),
  ]);
  if (v?.status !== "draft" || !costs) fail(back, "Salve o rascunho com os custos antes de aprovar.");
  if (fingerprint(v!, costs) !== text(form, "fingerprint")) fail(back, "O rascunho mudou. Recarregue e confira antes de aprovar.");
  const items = publicItems(v!.items);
  let minMarginBps = 0;
  let matched: Awaited<ReturnType<typeof policiesFor>> = [];
  try {
    minMarginBps = await marginFloor(supabase, workspace.id, items, workspace.commercial_rules.min_margin_bps, costs!.min_margin_bps, v!.quote_id);
    matched = await policiesFor(supabase, workspace.id, v!.quote_id, items);
  } catch (e) {
    fail(back, (e as Error).message);
  }
  const priced = priceQuote({ items, freightCents: v!.freight_cents, discountCents: v!.discount_cents, costs: costs as Costs, minMarginBps });
  // Prazo a gestão libera; margem abaixo do piso ou custo pendente, só o proprietário.
  const belowFloor = priced.total === 0 || priced.marginBps < minMarginBps || !!costs!.pending_costs?.length;
  if (belowFloor && role !== "owner") fail(back, "Somente o proprietário autoriza margem abaixo do mínimo ou custo pendente.");
  const rule = breaches(matched, priced);
  if (rule?.approver === "owner" && role !== "owner") fail(back, `Somente o proprietário autoriza: ${rule.reason}.`);
  await must(supabase.from("quote_versions").update({ margin_approved_by: user.id })
    .eq("workspace_id", workspace.id).eq("id", versionId).eq("status", "draft")
    .eq("freight_cents", v!.freight_cents).eq("discount_cents", v!.discount_cents).select("id"), back);
  await audit({ workspace, user }, "margin_exception_justified", "quote_versions", versionId,
    { justificativa: justification.slice(0, 500), margem_bps: priced.marginBps, piso_bps: minMarginBps, ...(rule ? { regra: rule.reason } : {}) });
  done(back, "Exceção aprovada.");
}

/** Só lê e sugere: não aprova nem altera a versão. */
export async function suggestMarginException(_: unknown, form: FormData) {
  const { supabase, workspace, user } = await requireContext(MANAGERS);
  const versionId = text(form, "version_id");
  const [{ data: v }, { data: costs }] = await Promise.all([
    supabase.from("quote_versions").select("quote_id,status,items,freight_cents,discount_cents,total_cents,scope")
      .eq("workspace_id", workspace.id).eq("id", versionId).maybeSingle(),
    supabase.from("quote_version_costs").select("*").eq("workspace_id", workspace.id).eq("quote_version_id", versionId).maybeSingle(),
  ]);
  if (v?.status !== "draft" || !costs) return { error: "Salve o rascunho com os custos antes." };
  if (costs.pending_costs?.length) return { error: "Há custo não informado: sem ele não há cálculo para sugerir." };
  try {
    const items = publicItems(v.items);
    const floor = await marginFloor(supabase, workspace.id, items, workspace.commercial_rules.min_margin_bps, costs.min_margin_bps, v.quote_id);
    const priced = priceQuote({ items, freightCents: v.freight_cents, discountCents: v.discount_cents, costs: costs as Costs, minMarginBps: floor });
    const rule = breaches(await policiesFor(supabase, workspace.id, v.quote_id, items), priced);
    const suggestion = await suggestException(aiDeps(workspace.id), {
      totalCents: priced.total, costCents: priced.cost, feeCents: Number(costs.fee_cents ?? 0), feeBps: workspace.commercial_rules.fee_bps ?? 0,
      marginBps: priced.marginBps, requiredBps: Math.max(floor, rule?.bps ?? 0),
      approver: priced.marginBps < floor ? "proprietário" : APPROVER_LABEL[rule?.approver ?? "commercial_manager"],
      context: [...items.map((i) => `Item: ${i.description}`), ...(v.scope ? [`Escopo: ${v.scope}`] : [])],
    });
    await audit({ workspace, user }, "margin_exception_suggested", "quote_versions", versionId, { origem: suggestion.source });
    return suggestion;
  } catch (e) {
    return { error: (e as Error).message };
  }
}

export async function publishVersion(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const quoteId = text(form, "quote_id");
  const versionId = text(form, "version_id");
  const back = `/cotacoes/${quoteId}`;
  if (form.get("supply_confirmed") !== "on") fail(back, "Confirme insumo, personalização e prazo antes de publicar.");
  const [{ data: versions }, { data: costs }] = await Promise.all([
    supabase.from("quote_versions").select("id,version,status,items,freight_cents,discount_cents,valid_until,delivery_estimate,margin_approved_by,created_at")
      .eq("workspace_id", workspace.id).eq("quote_id", quoteId).order("version", { ascending: false }),
    supabase.from("quote_version_costs").select("*").eq("workspace_id", workspace.id).eq("quote_version_id", versionId).maybeSingle(),
  ]);
  const latest = versions?.[0];
  if (!latest || latest.id !== versionId || latest.status !== "draft") fail(back, "Publique apenas o rascunho mais recente.");
  const items = publicItems(latest!.items);
  if (!items.length || items.some((i) => i.unit_price_cents <= 0)) fail(back, "Todos os itens precisam de preço.");
  if (!costs) fail(back, "Salve o rascunho com os custos antes de publicar.");
  if (latest!.valid_until < today(workspace.timezone)) fail(back, "A validade já passou.");
  const { data: orders } = await supabase.from("production_orders").select("id")
    .eq("workspace_id", workspace.id).in("quote_version_id", versions!.map((v) => v.id)).neq("status", "cancelled");
  if (orders?.length) fail(back, "Há ordem de produção ativa. Cancele-a antes de publicar outra versão.");
  // A exigência de margem é recalculada dos custos gravados, não lida da tela.
  let minMarginBps = 0;
  let matched: Awaited<ReturnType<typeof policiesFor>> = [];
  try {
    minMarginBps = await marginFloor(supabase, workspace.id, items, workspace.commercial_rules.min_margin_bps, costs!.min_margin_bps, quoteId);
    matched = await policiesFor(supabase, workspace.id, quoteId, items);
  } catch (e) {
    fail(back, (e as Error).message);
  }
  const priced = priceQuote({
    items, freightCents: latest!.freight_cents, discountCents: latest!.discount_cents, costs: costs as Costs, minMarginBps,
  });
  const reasons = approvalReasons({
    priced, minMarginBps, deliveryEstimate: latest!.delivery_estimate,
    neededBy: costs!.needed_by, leadDays: costs!.lead_days, today: today(workspace.timezone, new Date(latest!.created_at)),
    pending: costs!.pending_costs,
  });
  const rule = breaches(matched, priced);
  if (rule) reasons.push(rule.reason);
  if (reasons.length && !latest!.margin_approved_by) {
    // Grava a exigência para o botão de aprovação aparecer à gestão.
    await supabase.from("quote_versions").update({ needs_margin_approval: true }).eq("workspace_id", workspace.id).eq("id", versionId);
    fail(back, `Peça aprovação à gestão: ${reasons.join("; ")}.`);
  }
  // Logo por endereço externo: a cópia é guardada antes, para a publicação congelá-la.
  await copyExternalLogo(adminClient, workspace.id, versionId, (workspace.brand as { logo_url?: string } | null)?.logo_url);
  await must(supabase.from("quote_versions")
    .update({ status: "published", supply_confirmed: true, needs_margin_approval: reasons.length > 0, total_cents: priced.total })
    .eq("workspace_id", workspace.id).eq("id", versionId).select("id"), back);
  done(back, "Versão publicada. Gere o link para o cliente.");
}

export async function newVersion(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const quoteId = text(form, "quote_id");
  const back = `/cotacoes/${quoteId}`;
  const { data: last } = await supabase.from("quote_versions").select("*").eq("workspace_id", workspace.id).eq("quote_id", quoteId)
    .order("version", { ascending: false }).limit(1).single();
  if (!last || last.status === "draft") fail(back, "Já existe um rascunho aberto.");
  const start = today(workspace.timezone);
  const { data: costs } = await supabase.from("quote_version_costs").select("*").eq("workspace_id", workspace.id).eq("quote_version_id", last.id).maybeSingle();
  // Versão nova recomeça o prazo de produção: não promete antes do que dá para cumprir.
  const earliest = costs?.lead_days == null ? null : addDays(start, costs.lead_days);
  const delivery = earliest && last.delivery_estimate && last.delivery_estimate < earliest ? earliest : last.delivery_estimate;
  const [row] = await must(supabase.from("quote_versions").insert({
    workspace_id: workspace.id, quote_id: quoteId, version: last.version + 1, items: last.items,
    freight_cents: last.freight_cents, discount_cents: last.discount_cents, total_cents: last.total_cents, scope: last.scope,
    delivery_estimate: delivery, valid_until: addDays(start, workspace.commercial_rules.quote_days ?? 2),
    needs_margin_approval: true,
  }).select("id"), back);
  if (costs) await writeCosts(supabase, { ...costs, quote_version_id: row.id });
  done(back, "Nova versão criada como rascunho.");
}

/** Agenda o acompanhamento; o envio revalida permissão, janela e horários. */
async function followUp(workspaceId: string, quoteId: string, versionId: string) {
  const admin = adminClient();
  const { data } = await admin.from("quotes").select("opportunity_id, opportunities!inner(contact_id)")
    .eq("workspace_id", workspaceId).eq("id", quoteId).single();
  const contactId = (data?.opportunities as unknown as { contact_id: string | null } | null)?.contact_id;
  if (!data || !contactId) return;
  await followProposal(admin, workspaceId, { contactId, opportunityId: data.opportunity_id, quoteId, versionId });
}

export type LinkState = { url?: string; error?: string };

/** O token aparece uma única vez, na resposta; o banco guarda só o hash. */
export async function createProposalLink(_: LinkState, form: FormData): Promise<LinkState> {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const { data: quote, error: quoteError } = await supabase.from("quotes").select("opportunity_id")
    .eq("workspace_id", workspace.id).eq("id", text(form, "quote_id")).maybeSingle();
  if (quoteError || !quote) return { error: "Cotação não encontrada." };
  if (await opportunityBlocked(supabase, workspace.id, quote.opportunity_id)) {
    return { error: "Carteira protegida: envio da proposta bloqueado até a gestão liberar." };
  }
  // Margem e validade conferidas de novo, com todas as linhas (a RLS do operador não pode baixar o piso).
  let link: Awaited<ReturnType<typeof issueLink>>;
  try {
    link = await issueLink(adminClient(), supabase, workspace.id, text(form, "quote_id"));
  } catch (e) {
    return { error: (e as Error).message };
  }
  if (!link.token) return { error: `Link não gerado: ${link.error}` };
  if (link.status === "published") {
    await advanceFunnel(supabase, workspace.id, quote.opportunity_id, "Proposta enviada");
    await followUp(workspace.id, text(form, "quote_id"), link.versionId!).catch((e: Error) => console.error("acompanhamento da proposta", e.message));
  }
  return { url: `${appUrl()}/p/${link.token}` };
}

export async function revokeLink(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const back = `/cotacoes/${text(form, "quote_id")}`;
  await must(supabase.from("proposal_links").update({ revoked_at: new Date().toISOString() })
    .eq("workspace_id", workspace.id).eq("id", text(form, "id")).select("id"), back);
  done(back, "Link revogado.");
}

export async function createOrder(form: FormData) {
  const { supabase, workspace } = await requireContext(MANAGERS);
  const quoteId = text(form, "quote_id");
  const back = `/cotacoes/${quoteId}`;
  const [{ data: versions }, { data: art }] = await Promise.all([
    supabase.from("quote_versions").select("id,status,items,delivery_estimate").eq("workspace_id", workspace.id).eq("quote_id", quoteId),
    // "*": quote_version_id só existe depois da migração 0007.
    supabase.from("art_versions").select("*").eq("workspace_id", workspace.id).eq("quote_id", quoteId).eq("status", "approved")
      .order("version", { ascending: false }).limit(1).maybeSingle(),
  ]);
  const version = versions?.find((v) => v.status === "approved");
  if (!version || !art) fail(back, "A ordem exige proposta e arte aprovadas.");
  if (!artReleases(art!, version!, versions!)) fail(back, STALE_ART);
  const spec = productionSpec(publicItems(version!.items));
  const [order] = await must(supabase.from("production_orders").insert({
    workspace_id: workspace.id, partner_id: text(form, "partner_id") || null, quote_version_id: version!.id, art_version_id: art!.id,
    spec, quantity: spec.items.reduce((s, i) => s + i.quantity, 0), due_on: text(form, "due_on") || version!.delivery_estimate,
    delivery: text(form, "delivery") || null, instructions: text(form, "instructions") || null,
  }).select("id"), back);
  await supabase.from("production_events").insert({ workspace_id: workspace.id, order_id: order.id, status: "awaiting_supply", note: "Ordem criada" });
  redirect(`/producao/${order.id}`);
}

export async function addEntry(form: FormData) {
  const { supabase, workspace } = await requireContext(["owner", "finance"]);
  const back = `/cotacoes/${text(form, "quote_id")}`;
  const kind = text(form, "kind");
  let amount = 0;
  try {
    amount = money(text(form, "amount"), "valor");
  } catch (e) {
    fail(back, (e as Error).message);
  }
  if (!(kind in ENTRY_LABEL) || amount <= 0) fail(back, "Informe tipo e valor.");
  // Só vai na gravação quando informado: sem a migração 0056 o lançamento continua funcionando.
  const due = text(form, "due_on");
  if (due && kind !== "invoiced") fail(back, "Vencimento vale só para lançamento de faturado.");
  await must(supabase.from("finance_entries").insert({
    workspace_id: workspace.id, quote_id: text(form, "quote_id"), kind, amount_cents: amount, ...(due ? { due_on: due } : {}),
    occurred_on: text(form, "occurred_on") || today(workspace.timezone), note: text(form, "note") || null,
  }).select("id"), back);
  done(back, "Lançamento registrado.");
}
