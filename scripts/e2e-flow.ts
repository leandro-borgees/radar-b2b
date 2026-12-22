/** Cenários 3, 5 e 6: o mesmo fluxo comercial, executado em cada operação. */
import { randomUUID } from "node:crypto";
import { newToken, sha256 } from "@/lib/crypto";
import { queueConversion } from "@/modules/ads/conversions";
import { sendConversion } from "@/modules/ads/send";
import { advanceStage, moveStage } from "@/modules/crm/service";
import { productionSpec } from "@/modules/production/flow";
import { summarize } from "@/modules/production/finance";
import { priceQuote, publicItems } from "@/modules/sales/pricing";
import { storagePath } from "@/modules/sales/files";
import { submitQuote } from "@/modules/site/submit";
import { startSequence } from "@/modules/whatsapp/sequences";
import { POST as artPost } from "@/app/api/public/art/route";
import { POST as proposalPost } from "@/app/api/public/proposal/route";
import { POST as clickPost } from "@/app/api/public/whatsapp-click/route";
import { admin, anonClient, check, count, eq, must, ok, raised, refused, register, rows, wrote } from "./e2e-lib";
import { signUpload } from "@/modules/sales/direct-upload";
import { ALL_MIMES } from "@/modules/sales/files";
import { PDF, inbound, isoIn, oneRow, phone, publicPost, registerQuoteBucket, type Op } from "./e2e-setup";

export type Flow = {
  categoryId: string; productId: string; requestId: string; publicRef: string; oppId: string; instaOppId: string;
  companyId: string; contactId: string; quoteId: string; versionId: string; artId: string; artPath: string;
  orderId: string; attachmentPath: string;
};

export async function commercialFlow(op: Op, other: Op): Promise<Flow> {
  const { owner, sales } = op.u;
  const manager = op.u.cm ?? owner, finance = op.u.finance ?? owner;
  const t = (name: string) => `[${op.key}] ${name}`;
  const ws = op.ws;
  const f = {} as Flow;

  // ---------- catálogo diferente em cada operação ----------
  const productName = op.key === "a" ? "Garrafa térmica E2E" : "Caneca de cerâmica E2E";
  const category = await wrote(owner.db.from("categories").insert({ workspace_id: ws, slug: `cat-${op.key}`, name: productName }).select("id"));
  const product = await wrote(owner.db.from("products").insert({
    workspace_id: ws, category_id: category.id, slug: `produto-${op.key}`, name: productName, published: true,
  }).select("id"));
  f.categoryId = category.id; f.productId = product.id;

  // ---------- cenário 3: cotação pública ----------
  const google = {
    slug: op.slug, idempotency_key: randomUUID(), product: `produto-${op.key}`, name: "Cliente Google E2E",
    company: `Compradora ${op.key} ${op.runId}`, phone: phone(), quantity: "100", needed_by: isoIn(90).slice(0, 10),
    gclid: `gclid-${op.runId}`, utm_source: "google", utm_medium: "cpc", whatsapp_consent: "on",
  };
  const insta = {
    slug: op.slug, idempotency_key: randomUUID(), name: "Cliente Instagram E2E", company: `Segunda ${op.key} ${op.runId}`,
    phone: phone(), quantity: "50", utm_source: "instagram", utm_medium: "paid_social", fbclid: `fb-${op.runId}`,
  };
  await registerQuoteBucket(op, google.phone);
  await registerQuoteBucket(op, insta.phone);
  const submit = async (fields: Record<string, string>, file: File | null) => {
    const r = await submitQuote(admin, fields, file);
    ok(!("error" in r), "error" in r ? r.error : "");
    return r;
  };
  const sent = await submit(google, new File([PDF], "briefing.pdf"));
  const attachment = await oneRow<{ storage_path: string }>("attachments", { workspace_id: ws }, "storage_path");
  f.attachmentPath = attachment.storage_path;
  await register(op.runId, "storage", `private-files:${f.attachmentPath}`);
  const request = await oneRow<{ id: string; opportunity_id: string; whatsapp_clicked_at: string | null; origin: { channel: string; gclid: string } }>(
    "quote_requests", { workspace_id: ws, idempotency_key: google.idempotency_key });
  f.requestId = request.id; f.publicRef = sent.ref; f.oppId = request.opportunity_id;

  await check(t("3 pedido gravado sem clique no WhatsApp e ligado ao CRM"), () => {
    eq(request.whatsapp_clicked_at, null, "whatsapp_clicked_at");
    ok(request.opportunity_id, "sem oportunidade");
  });
  await check(t("3 origem gclid classificada como google_ads"), () => eq([request.origin.channel, request.origin.gclid], ["google_ads", google.gclid]));
  await check(t("3 reenvio idempotente não duplica pedido nem oportunidade"), async () => {
    const before = await count(admin, "opportunities", { workspace_id: ws });
    const again = await submit(google, null);
    eq([again.protocol, again.ref], [sent.protocol, sent.ref], "protocolo/referência");
    eq(await count(admin, "quote_requests", { workspace_id: ws, idempotency_key: google.idempotency_key }), 1, "pedidos");
    eq(await count(admin, "opportunities", { workspace_id: ws }), before, "oportunidades");
  });
  await submit(insta, null);
  const second = await oneRow<{ opportunity_id: string; origin: { channel: string } }>(
    "quote_requests", { workspace_id: ws, idempotency_key: insta.idempotency_key });
  f.instaOppId = second.opportunity_id;

  await check(t("3 anexo por envio direto: URL assinada, tipo conferido, vínculo e recusas"), async () => {
    const sign = async (target: string, type: string) => {
      const r = await signUpload(admin, { workspaceId: target, folder: "quote-requests", ownerId: randomUUID(), type, size: PDF.length, maxBytes: 8 * 1024 * 1024, allowed: ALL_MIMES });
      ok(!("error" in r), "error" in r ? r.error : "");
      return r;
    };
    const send = (path: string, token: string) => anonClient().storage.from("private-files").uploadToSignedUrl(path, token, PDF, { contentType: "application/pdf" });
    const base = () => ({ slug: op.slug, idempotency_key: randomUUID(), name: "Anexo direto E2E", phone: phone() });
    const present = async (path: string) => (await admin.storage.from("private-files").list(path.slice(0, path.lastIndexOf("/")))).data?.length ?? 0;

    // Sem token, o anônimo não grava nada.
    const stray = `${ws}/quote-requests/${randomUUID()}/${randomUUID()}.pdf`;
    ok((await anonClient().storage.from("private-files").upload(stray, PDF, { contentType: "application/pdf" })).error, "envio sem token foi aceito");

    const good = await sign(ws, "application/pdf");
    ok(!(await send(good.path, good.token)).error, "falha no envio com token");
    const fields = { ...base(), attachment_path: good.path, attachment_name: "direto.pdf" };
    await registerQuoteBucket(op, fields.phone);
    const r = await submitQuote(admin, fields, null);
    ok(!("error" in r), "error" in r ? r.error : "");
    const saved = await rows<{ mime_type: string; size_bytes: number; file_name: string }>(
      admin.from("attachments").select("mime_type,size_bytes,file_name").eq("workspace_id", ws).eq("storage_path", good.path));
    eq([saved.length, saved[0]?.mime_type, saved[0]?.size_bytes, saved[0]?.file_name], [1, "application/pdf", PDF.length, "direto.pdf"], "anexo gravado");

    // Extensão de imagem com bytes de PDF: recusado e apagado.
    const fake = await sign(ws, "image/png");
    ok(!(await send(fake.path, fake.token)).error, "falha no envio com token");
    const bad = { ...base(), attachment_path: fake.path };
    await registerQuoteBucket(op, bad.phone);
    ok("error" in (await submitQuote(admin, bad, null)), "tipo falso foi aceito");
    eq(await present(fake.path), 0, "arquivo falso deveria ter sido apagado");

    // Caminho de outro workspace e caminho com ".." são recusados.
    const foreign = await sign(other.ws, "application/pdf");
    for (const path of [foreign.path, `${ws}/quote-requests/../${other.ws}/x.pdf`]) {
      const b = { ...base(), attachment_path: path };
      await registerQuoteBucket(op, b.phone);
      ok("error" in (await submitQuote(admin, b, null)), "caminho indevido foi aceito");
    }
  });
  await check(t("3 origem Instagram pago classificada como instagram_ads"), () => eq(second.origin.channel, "instagram_ads"));

  const opp = await oneRow<{ company_id: string; contact_id: string; first_origin: { channel: string } }>("opportunities", { id: f.oppId });
  f.companyId = opp.company_id; f.contactId = opp.contact_id;
  await check(t("3 consentimento vira permissão transacional; automação espera o número escrever"), async () => {
    eq((await oneRow<{ whatsapp_permission: string }>("contacts", { id: f.contactId })).whatsapp_permission, "transactional");
    eq(await count(admin, "sequences", { workspace_id: ws, dedupe_key: `briefing:${f.requestId}` }), 0, "sequências antes da conversa");
  });

  await check(t("3 assinatura inválida do webhook é recusada"), async () => {
    eq((await inbound(op.phoneNumberId, google.phone, "forjado", undefined, true)).status, 401);
  });
  await check(t("3 referência de outra operação não é vinculada"), async () => {
    eq((await inbound(other.phoneNumberId, phone(), `Pedido ${f.publicRef}`)).status, 200);
    eq((await oneRow<{ conversation_at: string | null }>("quote_requests", { id: f.requestId })).conversation_at, null);
    eq(await count(admin, "conversations", { workspace_id: other.ws, opportunity_id: f.oppId }), 0, "conversas cruzadas");
  });
  await check(t("3 conversa recebida vinculada pelo public_ref, reentrega sem duplicar"), async () => {
    const first = await inbound(op.phoneNumberId, google.phone, `Olá, meu pedido é ${f.publicRef}`);
    eq(first.status, 200);
    eq((await inbound(op.phoneNumberId, google.phone, `Olá, meu pedido é ${f.publicRef}`, first.id)).status, 200);
    eq(await count(admin, "messages", { workspace_id: ws, provider_message_id: first.id }), 1, "mensagens");
    eq((await oneRow<{ opportunity_id: string }>("conversations", { workspace_id: ws, phone: google.phone })).opportunity_id, f.oppId);
    ok((await oneRow<{ conversation_at: string | null }>("quote_requests", { id: f.requestId })).conversation_at, "conversation_at vazio");
    eq(await count(admin, "sequences", { workspace_id: ws, dedupe_key: `briefing:${f.requestId}` }), 1, "sequência após a conversa");
  });
  await check(t("3 clique no WhatsApp registrado só quando a rota é chamada"), async () => {
    eq((await publicPost(op, clickPost, "wa-click", { ref: f.publicRef })).status, 200);
    ok((await oneRow<{ whatsapp_clicked_at: string | null }>("quote_requests", { id: f.requestId })).whatsapp_clicked_at, "sem registro");
  });

  // ---------- cenário 6: cotação qualificada ----------
  const conversions = (oppId: string) => rows<{ id: string; kind: string; provider: string; status: string; value_cents: number | null; detail: string | null }>(
    admin.from("conversion_events").select("id,kind,provider,status,value_cents,detail").eq("workspace_id", ws).eq("opportunity_id", oppId));
  const move = (oppId: string, stage: string) => moveStage(sales.db, admin, ws, oppId, stage);
  await move(f.oppId, "Qualificada");
  await move(f.instaOppId, "Qualificada");
  await check(t("6 qualificada gera uma conversão por oportunidade, sem duplicar"), async () => {
    await move(f.oppId, "Cotação");
    await move(f.oppId, "Qualificada");
    await queueConversion(admin, { workspaceId: ws, opportunityId: f.oppId, kind: "qualified_quote" });
    eq((await conversions(f.oppId)).map((c) => [c.kind, c.provider, c.status]), [["qualified_quote", "google", "pending"]]);
    eq((await conversions(f.instaOppId)).map((c) => [c.kind, c.provider, c.status]), [["qualified_quote", "meta", "pending"]]);
  });

  // ---------- cenário 5: orçamento (mesmas escritas das server actions, com o cliente do vendedor) ----------
  const quote = await wrote(sales.db.from("quotes").insert({ workspace_id: ws, opportunity_id: f.oppId, billed_by: `Faturamento ${op.key}` }).select("id"));
  f.quoteId = quote.id;
  const stageOf = async (oppId: string) => {
    const o = await oneRow<{ stage_id: string }>("opportunities", { id: oppId });
    return (await oneRow<{ name: string }>("funnel_stages", { id: o.stage_id })).name;
  };
  const advance = (stage: string) => advanceStage(sales.db, admin, ws, f.oppId, stage);
  await check(t("6 orçamento avança o funil para Cotação sem nova conversão"), async () => {
    await move(f.oppId, "Qualificada");
    ok(await advance("Cotação"), "não avançou");
    eq(await stageOf(f.oppId), "Cotação");
    eq((await conversions(f.oppId)).length, 1, "conversões");
  });
  const items = [{ description: productName, variant: "", engraving: "Laser", quantity: 100, unit_price_cents: 1000 }];
  const costs = { supply_cents: 30000, engraving_cents: 10000, other_direct_cents: 0, packaging_cents: 0, freight_cost_cents: 0 };
  const priced = priceQuote({ items, freightCents: 0, discountCents: 0, costs, minMarginBps: op.rules.min_margin_bps });
  const version = async (n: number) => {
    const v = await wrote(sales.db.from("quote_versions").insert({
      workspace_id: ws, quote_id: f.quoteId, version: n, items, total_cents: priced.total, valid_until: isoIn(10).slice(0, 10),
      needs_margin_approval: priced.needsApproval,
    }).select("id"));
    await wrote(sales.db.from("quote_version_costs").insert({ quote_version_id: v.id, workspace_id: ws, ...costs, margin_bps: priced.marginBps }).select("quote_version_id"));
    return v.id;
  };
  const publish = (id: string) => wrote(sales.db.from("quote_versions")
    .update({ status: "published", supply_confirmed: true }).eq("workspace_id", ws).eq("id", id).select("id"));
  const link = async (expiresInDays: number, revoked = false) => {
    const token = newToken();
    const row = await wrote(sales.db.from("proposal_links").insert({
      workspace_id: ws, quote_id: f.quoteId, token_hash: sha256(token), expires_at: isoIn(expiresInDays),
      ...(revoked ? { revoked_at: new Date().toISOString() } : {}),
    }).select("id"));
    return { token, id: row.id };
  };
  const respond = (token: string, v: string) => must<string>(admin.rpc("respond_proposal",
    { p_token_hash: sha256(token), p_version: v, p_decision: "approved", p_name: "Cliente E2E", p_comment: null }));

  const v1 = await version(1);
  await publish(v1);
  const live = await link(15);
  await check(t("6 proposta enviada avança o funil e nunca recua"), async () => {
    ok(await advance("Proposta enviada"), "não avançou");
    eq(await advance("Cotação"), false, "recuo");
    eq(await stageOf(f.oppId), "Proposta enviada");
  });
  await check(t("5 link de proposta inicia acompanhamento uma única vez"), async () => {
    const input = { contactId: f.contactId, opportunityId: f.oppId, automationKind: "proposal_followup" as const, dedupeKey: `proposal:${f.quoteId}` };
    ok((await startSequence(admin, ws, input)).started, "não iniciou");
    eq((await startSequence(admin, ws, input)).started, false, "repetição");
  });
  const v2 = await version(2);
  await publish(v2);
  f.versionId = v2;
  await check(t("5 publicar nova versão supera a anterior"), async () => eq((await oneRow<{ status: string }>("quote_versions", { id: v1 })).status, "superseded"));
  await check(t("5 aceite da versão superada é recusado"), async () => eq(await respond(live.token, v1), "versao_superada"));
  await check(t("5 link revogado é recusado"), async () => eq(await respond((await link(15, true)).token, v2), "link_invalido"));
  await check(t("5 link expirado é recusado"), async () => eq(await respond((await link(-1)).token, v2), "link_invalido"));
  await check(t("5 cliente autenticado não chama respond_proposal"), () => refused(sales.db.rpc("respond_proposal",
    { p_token_hash: sha256(live.token), p_version: v2, p_decision: "approved", p_name: "x", p_comment: null }), { code: "42501" }));
  await check(t("5 aceite da versão vigente pela rota pública e repetição"), async () => {
    const r = await publicPost(op, proposalPost, "proposal", { token: live.token, version: v2, decision: "approved", name: "Cliente E2E" });
    ok(r.status === 303 && r.headers.get("location")?.includes("?ok="), `resposta ${r.status} ${r.headers.get("location")}`);
    eq((await oneRow<{ status: string }>("quote_versions", { id: v2 })).status, "approved");
    eq(await respond(live.token, v2), "ja_registrado");
    eq(await count(admin, "proposal_decisions", { workspace_id: ws }), 1, "decisões");
  });

  // ---------- arte e produção ----------
  const artPath = storagePath(ws, "art", f.quoteId, "application/pdf");
  await register(op.runId, "storage", `private-files:${artPath}`);
  const uploaded = await sales.db.storage.from("private-files").upload(artPath, PDF, { contentType: "application/pdf" });
  ok(!uploaded.error, `upload da arte: ${uploaded.error?.message}`);
  const art = await wrote(sales.db.from("art_versions").insert({ workspace_id: ws, quote_id: f.quoteId, version: 1, storage_path: artPath }).select("id"));
  f.artId = art.id; f.artPath = artPath;
  const spec = productionSpec(publicItems(items));
  const order = () => manager.db.from("production_orders").insert({
    workspace_id: ws, partner_id: op.partnerId, quote_version_id: v2, art_version_id: f.artId, spec, quantity: 100,
  }).select("id");
  await check(t("5 ordem recusada sem arte aprovada"), () => raised(order(), "exige proposta e arte aprovadas"));

  const artLink = async () => {
    const token = newToken();
    await wrote(sales.db.from("art_versions").update({ token_hash: sha256(token), token_expires_at: isoIn(7) })
      .eq("workspace_id", ws).eq("id", f.artId).eq("status", "pending").select("id"));
    return token;
  };
  const decideArt = async (token: string) => (await publicPost(op, artPost, "art",
    { token, decision: "approved", name: "Cliente E2E" })).headers.get("location") ?? "";
  await check(t("5 link de arte revogado não aprova"), async () => {
    const token = await artLink();
    await wrote(sales.db.from("art_versions").update({ token_hash: null, token_expires_at: null }).eq("id", f.artId).select("id"));
    ok((await decideArt(token)).includes("?erro="), "aceitou link revogado");
    eq((await oneRow<{ status: string }>("art_versions", { id: f.artId })).status, "pending");
  });
  await check(t("5 arte aprovada pela rota pública"), async () => {
    ok((await decideArt(await artLink())).includes("?ok="), "rota recusou");
    eq((await oneRow<{ status: string }>("art_versions", { id: f.artId })).status, "approved");
  });
  await check(t("5 ordem de produção criada após proposta e arte"), async () => {
    f.orderId = (await wrote(order())).id;
    await wrote(manager.db.from("production_events").insert({ workspace_id: ws, order_id: f.orderId, status: "awaiting_supply", note: "Ordem criada" }).select("id"));
  });

  // ---------- venda e financeiro ----------
  await move(f.oppId, "Ganha");
  await check(t("6 avanço automático não reabre venda ganha"), async () => {
    eq(await advance("Proposta enviada"), false);
    eq(await stageOf(f.oppId), "Ganha");
  });
  await check(t("6 venda gera uma conversão com o valor aprovado, sem duplicar"), async () => {
    await queueConversion(admin, { workspaceId: ws, opportunityId: f.oppId, kind: "sale_won" });
    const sale = (await conversions(f.oppId)).filter((c) => c.kind === "sale_won");
    eq(sale.length, 1, "conversões de venda");
    eq([sale[0].provider, sale[0].status, Number(sale[0].value_cents)], ["google", "pending", priced.total]);
  });
  await check(t("6 envio com ALLOW_LIVE_CONVERSIONS desligado é simulado"), async () => {
    const list = await conversions(f.oppId);
    for (const c of list) await sendConversion(admin, ws, c.id);
    ok((await conversions(f.oppId)).every((c) => c.status === "pending" && c.detail?.startsWith("SIMULAÇÃO")), "não marcou simulação");
  });
  await check(t("6 recebimento registrado no financeiro"), async () => {
    for (const kind of ["invoiced", "received"]) {
      await wrote(finance.db.from("finance_entries").insert({ workspace_id: ws, quote_id: f.quoteId, kind, amount_cents: priced.total }).select("id"));
    }
    const entries = await rows<{ quote_id: string; kind: string; amount_cents: number }>(
      finance.db.from("finance_entries").select("quote_id,kind,amount_cents").eq("workspace_id", ws));
    const total = summarize([], [], entries.map((e) => ({ ...e, amount_cents: Number(e.amount_cents) })));
    eq([total.invoiced, total.received, total.open], [priced.total, priced.total, 0]);
  });

  // ---------- arte ligada à versão (exige a migração 0007) ----------
  await check(t("5 arte de outros itens não libera a produção; mudança só de preço libera"), async () => {
    const q = await wrote(sales.db.from("quotes").insert({ workspace_id: ws, opportunity_id: f.instaOppId, billed_by: "E2E arte" }).select("id"));
    const publishNext = async (n: number, list: typeof items) => {
      const total = list.reduce((s, i) => s + i.quantity * i.unit_price_cents, 0);
      const p = priceQuote({ items: list, freightCents: 0, discountCents: 0, costs, minMarginBps: op.rules.min_margin_bps });
      const v = await wrote(sales.db.from("quote_versions").insert({
        workspace_id: ws, quote_id: q.id, version: n, items: list, total_cents: total, valid_until: isoIn(10).slice(0, 10), needs_margin_approval: p.needsApproval,
      }).select("id"));
      await wrote(sales.db.from("quote_version_costs").insert({ quote_version_id: v.id, workspace_id: ws, ...costs, margin_bps: p.marginBps }).select("quote_version_id"));
      await publish(v.id);
      return v.id;
    };
    const token = newToken();
    const approveVersion = async (v: string) => {
      const proposal = newToken();
      await wrote(sales.db.from("proposal_links").insert({ workspace_id: ws, quote_id: q.id, token_hash: sha256(proposal), expires_at: isoIn(15) }).select("id"));
      eq(await respond(proposal, v), "ok", "aceite");
    };
    const first = await publishNext(1, items);
    const path = storagePath(ws, "art", q.id, "application/pdf");
    const a = await wrote(sales.db.from("art_versions").insert({ workspace_id: ws, quote_id: q.id, version: 1, storage_path: path }).select("id"));
    await wrote(sales.db.from("art_versions").update({ token_hash: sha256(token), token_expires_at: isoIn(7) }).eq("id", a.id).select("id"));
    ok((await decideArt(token)).includes("?ok="), "arte não aprovada");
    const tryOrder = (v: string) => manager.db.from("production_orders").insert({
      workspace_id: ws, partner_id: op.partnerId, quote_version_id: v, art_version_id: a.id, spec, quantity: 100,
    }).select("id");

    const changed = await publishNext(2, [{ ...items[0], engraving: "Serigrafia" }]);
    await approveVersion(changed);
    await raised(tryOrder(changed), "arte aprovada é de itens diferentes");
    // A ligação não pode ser trocada pela API.
    await sales.db.from("art_versions").update({ quote_version_id: changed }).eq("id", a.id);
    eq((await oneRow<{ quote_version_id: string }>("art_versions", { id: a.id })).quote_version_id, first, "ligação");

    const repriced = await publishNext(3, [{ ...items[0], unit_price_cents: 1100 }]);
    await approveVersion(repriced);
    const created = await wrote(tryOrder(repriced));
    await wrote(manager.db.from("production_orders").update({ status: "cancelled" }).eq("id", created.id).select("id"));
  });
  return f;
}
