/** Cenários 1 (isolamento entre operações) e 8 (papéis). Exigem os dados dos demais cenários. */
import { randomUUID } from "node:crypto";
import { sha256 } from "@/lib/crypto";
import { createOpportunity } from "@/modules/crm/service";
import {
  WORKSPACE_TABLES, admin, anonClient, check, count, eq, must, noRows, ok, raised, refused, register, rlsDenied, rows, wrote,
  type User,
} from "./e2e-lib";
import { PDF, isoIn, oneRow, phone, type Op } from "./e2e-setup";
import type { Flow } from "./e2e-flow";

/** Dados mínimos nas tabelas que os fluxos não preenchem, para a matriz não passar no vazio. */
export async function seedExtras(op: Op, f: Flow) {
  const { owner, sales, media } = op.u;
  const ws = op.ws;
  const add = (user: User, table: string, row: Record<string, unknown>) =>
    wrote<Record<string, string>>(user.db.from(table).insert({ workspace_id: ws, ...row }).select("*"));
  await add(owner, "invites", { email: `${op.runId}-convite@example.invalid`, role: "sales", token_hash: sha256(randomUUID()), expires_at: isoIn(1) });
  const free = await add(sales, "companies", { name: `Livre ${op.runId}` });
  await add(owner, "protection_exceptions", { company_id: free.id, justification: "Exceção descartável do e2e", expires_at: isoIn(1) });
  const source = await add(owner, "event_sources", { name: "Fonte E2E", kind: "manual" });
  await must(admin.from("source_runs").insert({ workspace_id: ws, source_id: source.id, status: "ok" }));
  await add(sales, "tasks", { opportunity_id: f.oppId, title: "Tarefa E2E" });
  await add(owner, "domains", { host: `${op.runId}.example.invalid` });
  await add(media, "landing_pages", { slug: "e2e", title: "Página E2E" });
  // Tabela da 0005: se faltar, falha só esta verificação e os demais cenários continuam.
  await check("8 tabela reactivation_drafts existe e aceita o vendedor (0005)",
    () => add(sales, "reactivation_drafts", { company_id: f.companyId, body: "Rascunho E2E" }));
  await add(media, "ad_metrics", { channel: "google_search", campaign_external_id: "e2e", day: isoIn(-1).slice(0, 10), source: "demo" });
  await must(admin.from("ai_usage").insert({ workspace_id: ws, purpose: "e2e", tokens: 1 }));
}

export async function isolation(a: Op, b: Op, fa: Flow, fb: Flow) {
  const intruder = b.u.owner, seller = b.u.sales;

  await check("1 cada operação tem marca e catálogo próprios", async () => {
    const [wa, wb] = await Promise.all([a, b].map((o) => oneRow<{ brand: { name: string } }>("workspaces", { id: o.ws })));
    const [pa, pb] = await Promise.all([fa, fb].map((f) => oneRow<{ name: string }>("products", { id: f.productId })));
    ok(wa.brand.name !== wb.brand.name && pa.name !== pb.name, "marca ou catálogo iguais");
  });

  for (const table of [...WORKSPACE_TABLES, "audit_log"]) {
    await check(`1 leitura isolada: ${table}`, async () => {
      ok(await count(admin, table, { workspace_id: a.ws }) > 0, "sem dados na operação A: isolamento não verificado");
      for (const user of [intruder, seller]) eq(await count(user.db, table, { workspace_id: a.ws }), 0, "linhas visíveis");
    });
  }
  await check("1 workspaces e organizações da outra operação invisíveis", async () => {
    eq(await count(intruder.db, "workspaces", { id: a.ws }), 0);
    eq(await count(intruder.db, "organizations", { id: a.orgId }), 0);
    eq((await rows(intruder.db.from("workspaces").select("id"))).map((w) => w.id), [b.ws], "workspaces de B");
  });
  await check("1 anônimo não lê dados", async () => {
    const anon = anonClient();
    for (const table of ["workspaces", "companies", "quote_requests", "proposal_links", "messages"]) {
      const { data, error } = await anon.from(table).select("*").limit(1);
      ok(error?.code === "42501" || (!error && data?.length === 0), `${table}: ${error?.message ?? "linhas visíveis"}`);
    }
  });

  const writes: [string, string, string, Record<string, unknown>, string][] = [
    ["companies", "id", fa.companyId, { name: "invadido" }, "name"],
    ["contacts", "id", fa.contactId, { name: "invadido" }, "name"],
    ["opportunities", "id", fa.oppId, { title: "invadido" }, "title"],
    ["products", "id", fa.productId, { name: "invadido" }, "name"],
    ["production_orders", "id", fa.orderId, { status: "cancelled" }, "status"],
    ["workspaces", "id", a.ws, { name: "invadido" }, "name"],
  ];
  for (const [table, key, id, patch, column] of writes) {
    await check(`1 B não altera nem apaga ${table} de A`, async () => {
      const before = (await oneRow(table, { [key]: id }))[column];
      await noRows(intruder.db.from(table).update(patch).eq(key, id).select(key));
      if (table !== "workspaces") await noRows(intruder.db.from(table).delete().eq(key, id).select(key));
      eq((await oneRow(table, { [key]: id }))[column], before, column);
    });
  }
  await check("1 B não insere no workspace de A", async () => {
    await rlsDenied(intruder.db.from("companies").insert({ workspace_id: a.ws, name: "invasão" }));
    await rlsDenied(intruder.db.from("memberships").insert({ workspace_id: a.ws, user_id: intruder.id, role: "owner" }));
    await rlsDenied(intruder.db.from("finance_entries").insert({ workspace_id: a.ws, quote_id: fa.quoteId, kind: "received", amount_cents: 1 }));
  });

  // Referência cruzada: linha no próprio workspace apontando para ID de A.
  const refs: [string, string, Record<string, unknown>][] = [
    ["contato -> empresa", "contacts", { name: "x", source: "e2e", company_id: fa.companyId }],
    ["oportunidade -> empresa", "opportunities", {
      title: "x", signal_reason: "e2e", company_id: fa.companyId,
      stage_id: (await rows<{ id: string }>(admin.from("funnel_stages").select("id").eq("workspace_id", b.ws).limit(1)))[0].id,
    }],
    ["orçamento -> oportunidade", "quotes", { opportunity_id: fa.oppId, billed_by: "x" }],
    ["versão -> orçamento", "quote_versions", { quote_id: fa.quoteId, version: 99, valid_until: isoIn(1).slice(0, 10) }],
    ["link -> orçamento", "proposal_links", { quote_id: fa.quoteId, token_hash: sha256(randomUUID()), expires_at: isoIn(1) }],
    ["produto -> categoria", "products", { slug: "cruzado", name: "x", category_id: fa.categoryId }],
    ["conversa -> contato", "conversations", { phone: phone(), contact_id: fa.contactId }],
  ];
  for (const [name, table, row] of refs) {
    await check(`1 referência cruzada barrada: ${name}`, () =>
      refused(intruder.db.from(table).insert({ workspace_id: b.ws, ...row }), { code: "23503" }));
  }
  await check("1 arte de B não aponta para arquivo de A", () => refused(intruder.db.from("art_versions")
    .insert({ workspace_id: b.ws, quote_id: fb.quoteId, version: 99, storage_path: fa.artPath }), { code: "23514" }));

  await check("1 RPC: carteira de A não é consultável por B", async () => {
    eq(await must(intruder.db.rpc("is_company_protected", { ws: a.ws, company: fa.companyId })), null);
  });
  await check("1 RPCs de servidor negadas a usuários", async () => {
    await refused(intruder.db.rpc("claim_jobs", { batch: 0 }), { code: "42501" });
    await refused(intruder.db.rpc("hit_rate_limit", { p_bucket: `e2e:${a.runId}`, p_max: 1, p_window_seconds: 60 }), { code: "42501" });
    await refused(intruder.db.rpc("respond_proposal", { p_token_hash: "x", p_version: fa.versionId, p_decision: "approved", p_name: "x", p_comment: null }), { code: "42501" });
  });

  const fetched = async (url: string) => (await fetch(url)).status;
  await check("1 storage: dono baixa por URL assinada (controle positivo)", async () => {
    for (const [op, f] of [[a, fa], [b, fb]] as const) {
      for (const path of [f.artPath, f.attachmentPath]) {
        const { data, error } = await op.u.sales.db.storage.from("private-files").createSignedUrl(path, 60);
        ok(!error && data, error?.message);
        eq(await fetched(data.signedUrl), 200);
      }
    }
  });
  await check("1 storage: B não assina, baixa, envia, sobrescreve nem apaga arquivo de A", async () => {
    const bucket = intruder.db.storage.from("private-files");
    for (const path of [fa.artPath, fa.attachmentPath]) {
      ok((await bucket.createSignedUrl(path, 60)).error, `assinou ${path}`);
      ok((await bucket.download(path)).error, `baixou ${path}`);
    }
    const intrusion = `${a.ws}/art/${fa.quoteId}/${randomUUID()}.pdf`;
    await register(a.runId, "storage", `private-files:${intrusion}`);
    ok((await bucket.upload(intrusion, PDF, { contentType: "application/pdf" })).error, "upload no prefixo de A");
    ok((await bucket.upload(fa.artPath, PDF, { contentType: "application/pdf", upsert: true })).error, "sobrescreveu");
    await bucket.remove([fa.artPath]);
    ok(!(await admin.storage.from("private-files").download(fa.artPath)).error, "arquivo de A foi apagado");
  });
  await check("1 storage: catálogo grava só no próprio prefixo", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    for (const [user, ws, allowed] of [[a.u.owner, a.ws, true], [intruder, a.ws, false]] as const) {
      const path = `${ws}/e2e/${randomUUID()}.png`;
      await register(a.runId, "storage", `catalog:${path}`);
      const { error } = await user.db.storage.from("catalog").upload(path, png, { contentType: "image/png" });
      eq(!error, allowed, `upload ${allowed ? "do dono" : "do intruso"} (${error?.message ?? "aceito"})`);
    }
  });
}

/** Papéis com SELECT por tabela, conforme as migrações. */
const READERS: Record<string, string> = {
  partners: "owner cm sales production finance", invites: "owner", companies: "owner cm sales finance",
  contacts: "owner cm sales", protected_accounts: "owner cm", protection_exceptions: "owner cm",
  funnel_stages: "owner cm sales finance media", event_sources: "owner cm sales", source_runs: "owner cm sales",
  events: "owner cm sales", participations: "owner cm sales", match_reviews: "owner cm sales",
  opportunities: "owner cm sales finance", activities: "owner cm sales", tasks: "owner cm sales",
  domains: "owner cm media", categories: "owner cm sales media", products: "owner cm sales media",
  landing_pages: "owner cm sales media", quote_requests: "owner cm sales", attachments: "owner cm sales",
  quotes: "owner cm sales finance", quote_versions: "owner cm sales finance", quote_version_costs: "owner cm sales finance",
  proposal_links: "owner cm sales", proposal_decisions: "owner cm sales finance",
  art_versions: "owner cm sales production partner", production_orders: "owner cm sales production finance partner",
  production_events: "owner cm sales production partner", finance_entries: "owner finance cm", connections: "owner cm sales media",
  conversations: "owner cm sales", messages: "owner cm sales", message_templates: "owner cm sales", automations: "owner cm sales",
  sequences: "owner cm sales", campaigns: "owner cm media", campaign_changes: "owner cm media", ad_metrics: "owner cm media finance",
  conversion_events: "owner cm media", import_batches: "owner cm", past_orders: "owner cm sales finance", ai_usage: "owner",
  reactivation_drafts: "owner cm sales", audit_log: "owner", jobs: "", webhook_events: "",
};

export async function roles(a: Op, f: Flow) {
  const { owner, cm, sales, media, production, finance, partner, partner2 } = a.u;
  const ws = a.ws;
  const who = { owner, cm, sales, media, production, finance, partner };

  for (const [role, user] of Object.entries(who)) {
    await check(`8 leitura por papel: ${role}`, async () => {
      const wrong: string[] = [];
      for (const [table, readers] of Object.entries(READERS)) {
        const visible = await count(user.db, table, { workspace_id: ws });
        const allowed = readers.split(" ").includes(role);
        if (allowed !== visible > 0) wrong.push(`${table}=${visible} (deveria ${allowed ? "ler" : "não ler"})`);
      }
      ok(!wrong.length, wrong.join(", "));
      const all = await count(admin, "memberships", { workspace_id: ws });
      eq(await count(user.db, "memberships", { workspace_id: ws }), ["owner", "cm"].includes(role) ? all : 1, "vínculos visíveis");
      eq(await count(user.db, "connection_secrets"), 0, "connection_secrets");
    });
  }
  await check("8 outra parceira não vê ordem, arte nem arquivo", async () => {
    for (const table of ["production_orders", "art_versions", "production_events"]) eq(await count(partner2.db, table, { workspace_id: ws }), 0, table);
    ok((await partner2.db.storage.from("private-files").createSignedUrl(f.artPath, 60)).error, "assinou a arte");
  });

  /** UPDATE barrado por RLS: zero linhas e valor inalterado. */
  const blocked = async (user: User, table: string, id: string, patch: Record<string, unknown>) => {
    const column = Object.keys(patch)[0];
    const before = (await oneRow(table, { id }))[column];
    await noRows(user.db.from(table).update(patch).eq("id", id).select("id"));
    eq((await oneRow(table, { id }))[column], before, column);
  };
  const changes = (user: User, table: string, id: string, patch: Record<string, unknown>) =>
    wrote(user.db.from(table).update(patch).eq("id", id).select("id"));

  // ---------- escritas permitidas e negadas por RLS ----------
  await check("8 vendedor: altera o que é comercial e não o que é da gestão", async () => {
    await changes(sales, "opportunities", f.oppId, { next_action: "ligar" });
    await blocked(sales, "products", f.productId, { name: "x" });
    await rlsDenied(sales.db.from("protected_accounts").insert({ workspace_id: ws, company_name: "x" }));
    await rlsDenied(sales.db.from("funnel_stages").insert({ workspace_id: ws, name: "x", position: 99 }));
    await rlsDenied(sales.db.from("finance_entries").insert({ workspace_id: ws, quote_id: f.quoteId, kind: "received", amount_cents: 1 }));
    await rlsDenied(sales.db.from("automations").insert({ workspace_id: ws, kind: "missing_info" }));
    await rlsDenied(sales.db.from("production_orders").insert({ workspace_id: ws, quote_version_id: f.versionId, art_version_id: f.artId, spec: {}, quantity: 1 }));
  });
  await check("8 vendedor não se promove nem cria vínculo", async () => {
    const membership = await oneRow<{ id: string }>("memberships", { workspace_id: ws, user_id: sales.id });
    await blocked(sales, "memberships", membership.id, { role: "owner" });
    await rlsDenied(sales.db.from("memberships").insert({ workspace_id: ws, user_id: randomUUID(), role: "owner" }));
  });
  await check("8 mídia: edita páginas; não lê nem altera CRM e financeiro", async () => {
    const page = await oneRow<{ id: string }>("landing_pages", { workspace_id: ws });
    await changes(media, "landing_pages", page.id, { title: "Editada" });
    await blocked(media, "opportunities", f.oppId, { title: "x" });
    await blocked(media, "products", f.productId, { name: "x" });
    await rlsDenied(media.db.from("contacts").insert({ workspace_id: ws, name: "x", source: "e2e" }));
  });
  await check("8 produção: altera a ordem; não altera orçamento nem financeiro", async () => {
    await changes(production, "production_orders", f.orderId, { status: "supply_ordered" });
    await wrote(production.db.from("production_events").insert({ workspace_id: ws, order_id: f.orderId, status: "supply_ordered" }).select("id"));
    await blocked(production, "quotes", f.quoteId, { billed_by: "x" });
    await rlsDenied(production.db.from("finance_entries").insert({ workspace_id: ws, quote_id: f.quoteId, kind: "received", amount_cents: 1 }));
  });
  await check("8 financeiro: lança; não altera oportunidade, versão nem ordem", async () => {
    await wrote(finance.db.from("finance_entries").insert({ workspace_id: ws, quote_id: f.quoteId, kind: "realized_cost", amount_cents: 100 }).select("id"));
    await blocked(finance, "opportunities", f.oppId, { title: "x" });
    await blocked(finance, "quote_versions", f.versionId, { status: "superseded" });
    await blocked(finance, "production_orders", f.orderId, { status: "cancelled" });
  });

  // ---------- parceiro ----------
  await check("8 parceiro atualiza o andamento e lê a arte da própria ordem", async () => {
    await changes(partner, "production_orders", f.orderId, { status: "in_production" });
    await wrote(partner.db.from("production_events").insert({ workspace_id: ws, order_id: f.orderId, status: "in_production" }).select("id"));
    const { data, error } = await partner.db.storage.from("private-files").createSignedUrl(f.artPath, 60);
    ok(!error && data, `arte: ${error?.message}`);
    eq((await fetch(data.signedUrl)).status, 200);
    ok((await partner.db.storage.from("private-files").createSignedUrl(f.attachmentPath, 60)).error, "leu o anexo comercial");
  });
  await check("8 parceiro não altera outro campo da ordem", () => raised(
    partner.db.from("production_orders").update({ due_on: isoIn(5).slice(0, 10) }).eq("id", f.orderId).select("id"), "Parceiro só atualiza o status"));
  await check("8 parceiro não cancela a ordem (0005)", () => raised(
    partner.db.from("production_orders").update({ status: "cancelled" }).eq("id", f.orderId).select("id"), "Cancelamento é feito pela operação"));
  await check("8 outra parceira não altera a ordem", () => blocked(partner2, "production_orders", f.orderId, { status: "shipped" }));

  // ---------- arquivos de arte (0005) ----------
  await check("8 produção envia arte (0005), mas não anexos de cotação", async () => {
    for (const [folder, allowed] of [["art", true], ["quote-requests", false]] as const) {
      const path = `${ws}/${folder}/${randomUUID()}/${randomUUID()}.pdf`;
      await register(a.runId, "storage", `private-files:${path}`);
      const { error } = await production.db.storage.from("private-files").upload(path, PDF, { contentType: "application/pdf" });
      eq(!error, allowed, `${folder} (${error?.message ?? "aceito"})`);
    }
    ok(!(await production.db.storage.from("private-files").createSignedUrl(f.artPath, 60)).error, "não leu a arte");
  });

  // ---------- proteções da migração 0005 pela API ----------
  const guarded = await oneRow<{ company_id: string }>("participations", {
    workspace_id: ws,
    company_id: (await oneRow<{ id: string }>("companies", { workspace_id: ws, name: `Gama Textil ${a.runId.slice(4)}` })).id,
  }, "company_id");
  await check("8 vendedor não altera identificadores de conta protegida (0005)", async () => {
    await raised(sales.db.from("companies").update({ domain: "outro.example.invalid" }).eq("id", guarded.company_id).select("id"), "Conta protegida");
    await changes(cm, "companies", guarded.company_id, { aliases: ["Gama E2E"] });
  });
  await check("8 conta protegida: entrada do cliente vai para triagem e só a gestão libera (0005)", async () => {
    const made = await createOpportunity(sales.db, ws, {
      title: "Pedido de conta protegida", signal: "public_request", signalReason: "e2e", companyId: guarded.company_id, inbound: true,
    });
    ok(!made.blocked, "bloqueou entrada do cliente");
    eq((await oneRow<{ needs_triage: boolean }>("opportunities", { id: made.id })).needs_triage, true, "needs_triage");
    await raised(sales.db.from("opportunities").update({ needs_triage: false }).eq("id", made.id).select("id"), "Somente a gestão");
    await changes(cm, "opportunities", made.id, { needs_triage: false });
    const stage = await oneRow<{ stage_id: string }>("opportunities", { id: made.id }, "stage_id");
    const forced = await wrote(sales.db.from("opportunities").insert({
      workspace_id: ws, company_id: guarded.company_id, stage_id: stage.stage_id, title: "direto", signal_reason: "e2e", needs_triage: false,
    }).select("needs_triage"));
    eq((forced as unknown as { needs_triage: boolean }).needs_triage, true, "inserção direta");
  });
  await check("8 primeira origem imutável; origem atribuída só pela gestão (0005)", async () => {
    await raised(sales.db.from("opportunities").update({ first_origin: { channel: "manual" } }).eq("id", f.oppId).select("id"), "primeira origem");
    await raised(owner.db.from("opportunities").update({ first_origin: { channel: "manual" } }).eq("id", f.oppId).select("id"), "primeira origem");
    await raised(sales.db.from("opportunities").update({ attributed_origin: { channel: "manual" } }).eq("id", f.oppId).select("id"), "Somente a gestão");
    await changes(cm, "opportunities", f.oppId, { attributed_origin: { channel: "manual" } });
  });
  await check("8 só a gestão reativa contato descadastrado (0005)", async () => {
    const contact = await wrote(sales.db.from("contacts").insert({ workspace_id: ws, name: "Saiu", source: "e2e", whatsapp_permission: "opted_out" }).select("id"));
    await raised(sales.db.from("contacts").update({ whatsapp_permission: "marketing" }).eq("id", contact.id).select("id"), "reativa um contato");
    await changes(cm, "contacts", contact.id, { whatsapp_permission: "transactional" });
  });
  await check("8 envio e status de mensagem só pelo servidor (0005)", async () => {
    const conversation = await rows<{ id: string }>(admin.from("conversations").select("id").eq("workspace_id", ws).limit(1));
    const base = { workspace_id: ws, conversation_id: conversation[0].id };
    const note = await wrote(sales.db.from("messages").insert({ ...base, direction: "note", body: "nota", status: "recorded" }).select("id"));
    const msg = "registrados pelo servidor";
    await raised(sales.db.from("messages").insert({ ...base, direction: "out", body: "x", status: "sent" }), msg);
    await raised(sales.db.from("messages").insert({ ...base, direction: "note", status: "recorded", provider_message_id: "falso" }), msg);
    await raised(sales.db.from("messages").update({ status: "read" }).eq("id", note.id).select("id"), msg);
  });
  await check("8 vendedor não apaga orçamento nem empresa (0006)", async () => {
    for (const table of ["quotes", "companies"]) {
      const before = await count(admin, table, { workspace_id: ws });
      await noRows(sales.db.from(table).delete().eq("workspace_id", ws).select("id"));
      eq(await count(admin, table, { workspace_id: ws }), before, table);
    }
  });
  await check("8 usuário não marca conexão como verificada (0006)", () => raised(sales.db.from("connections").insert({
    workspace_id: ws, provider: "whatsapp", external_account_id: "000000000001", display_name: "x", status: "connected",
  }), "servidor"));
  await check("8 margem, custos e aceite protegidos (0003 e 0005)", async () => {
    const quote = await wrote(sales.db.from("quotes").insert({ workspace_id: ws, opportunity_id: f.instaOppId, billed_by: "E2E" }).select("id"));
    const draft = { workspace_id: ws, quote_id: quote.id, valid_until: isoIn(5).slice(0, 10), total_cents: 10000 };
    await raised(sales.db.from("quote_versions").insert({ ...draft, version: 2, status: "published" }), "nasce como rascunho");
    const v = await wrote(sales.db.from("quote_versions").insert({ ...draft, version: 1, needs_margin_approval: true }).select("id"));
    // needs_margin_approval=false na mesma chamada contorna o gatilho antigo; o de 0005 precisa barrar.
    const publish = () => sales.db.from("quote_versions")
      .update({ status: "published", supply_confirmed: true, needs_margin_approval: false }).eq("id", v.id).select("id");
    await raised(publish(), "Informe os custos");
    await wrote(sales.db.from("quote_version_costs").insert({ workspace_id: ws, quote_version_id: v.id, supply_cents: 9500 }).select("quote_version_id"));
    await raised(publish(), "Margem abaixo do mínimo");
    await raised(sales.db.from("quote_versions").update({ margin_approved_by: sales.id }).eq("id", v.id).select("id"), "Somente a gestão aprova margem");
    await changes(cm, "quote_versions", v.id, { margin_approved_by: cm.id });
    await wrote(publish());
    await raised(sales.db.from("quote_version_costs").update({ supply_cents: 1 }).eq("quote_version_id", v.id).select("quote_version_id"), "Custos de versão publicada");
    await raised(sales.db.from("quote_versions").update({ status: "draft" }).eq("id", v.id).select("id"), "não volta a rascunho");
    await raised(sales.db.from("quote_versions").update({ status: "approved" }).eq("id", v.id).select("id"), "registrado pelo link");
    await raised(sales.db.from("quote_versions").update({ total_cents: 1 }).eq("id", v.id).select("id"), "Versão publicada não pode ser alterada");
  });
  await check("8 verificação de domínio só pelo servidor (0005)", async () => {
    const domain = await oneRow<{ id: string }>("domains", { workspace_id: ws });
    await raised(owner.db.from("domains").update({ verified_at: new Date().toISOString() }).eq("id", domain.id).select("id"), "feita pelo servidor");
    await wrote(admin.from("domains").update({ verified_at: new Date().toISOString() }).eq("id", domain.id).select("id"));
  });
  await check("8 etapa com oportunidades não pode ser removida (0005)", async () => {
    const stage = (await oneRow<{ stage_id: string }>("opportunities", { id: f.oppId }, "stage_id")).stage_id;
    const before = await count(admin, "opportunities", { workspace_id: ws });
    await refused(owner.db.from("funnel_stages").delete().eq("id", stage).select("id"), { code: "23503" });
    eq(await count(admin, "opportunities", { workspace_id: ws }), before, "oportunidades");
  });
  await check("8 uma conversão por oportunidade e tipo entre provedores (0005)", () => refused(admin.from("conversion_events").insert({
    workspace_id: ws, opportunity_id: f.oppId, provider: "meta", kind: "sale_won", event_id: "duplicado", occurred_at: new Date().toISOString(),
  }), { code: "23505" }));

  // Por último: revoga o vínculo do vendedor e confirma que o acesso some.
  await check("8 vínculo revogado perde o acesso", async () => {
    const membership = await oneRow<{ id: string }>("memberships", { workspace_id: ws, user_id: sales.id });
    await changes(owner, "memberships", membership.id, { revoked_at: new Date().toISOString() });
    for (const table of ["companies", "opportunities", "quotes", "workspaces"]) {
      eq(await count(sales.db, table, table === "workspaces" ? { id: ws } : { workspace_id: ws }), 0, table);
    }
  });
}
