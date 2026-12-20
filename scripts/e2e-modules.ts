/** Cenários 2 (radar), 4 (campanhas) e 7 (reativação e automações). Rodam na operação A. */
import { approvalValid, type CampaignRow } from "@/modules/ads/gate";
import { publishCampaign } from "@/modules/ads/publish";
import { SUGGESTED_KEYWORDS, specHash, validateCampaign, type Channel } from "@/modules/ads/spec";
import type { Job } from "@/lib/jobs";
import { approachBy } from "@/modules/radar/deadline";
import { ingest, type Scope } from "@/modules/radar/ingest";
import { autoMapping, validateRows } from "@/modules/reactivation/mapping";
import { reactivationKey } from "@/modules/reactivation/automation";
import { buildQueue } from "@/modules/reactivation/queue";
import { describeItem, loadOrders } from "@/modules/reactivation/service";
import { importRows } from "@/modules/reactivation/import";
import { sequenceStep } from "@/modules/whatsapp/jobs";
import { automationBlock, startSequence } from "@/modules/whatsapp/sequences";
import { admin, check, count, eq, noRows, ok, raised, rows, wrote } from "./e2e-lib";
import { digits, inbound, oneRow, phone, type Op } from "./e2e-setup";

export async function radar(op: Op) {
  const { owner, sales } = op.u;
  const ws = op.ws, tag = op.runId.slice(4);
  const company = async (name: string, domain: string) =>
    (await wrote(sales.db.from("companies").insert({ workspace_id: ws, name, domain }).select("id"))).id;
  const known = await company(`Alfa Metais ${tag}`, `alfa-${tag}.example.invalid`);
  const guarded = await company(`Gama Textil ${tag}`, `gama-${tag}.example.invalid`);
  await wrote(owner.db.from("protected_accounts").insert({
    workspace_id: ws, partner_id: op.partnerId, company_name: `Gama Textil ${tag}`, domain: `gama-${tag}.example.invalid`,
  }).select("id"));

  const year = new Date().getUTCFullYear() + 1;
  const scope: Scope = { db: sales.db, workspaceId: ws, timezone: op.timezone, rules: op.rules, ownerId: sales.id };
  const exhibitors = [
    { company: "Razão diferente, mesmo domínio", domain: `alfa-${tag}.example.invalid`, booth: "A1" },
    { company: `Beta Logistica ${tag}`, domain: `beta-${tag}.example.invalid` },
    { company: `Gama Textil ${tag}`, domain: `gama-${tag}.example.invalid` },
    // Nome contido no de uma empresa existente: vai para revisão humana.
    { company: `Alfa Metais ${tag} Nordeste` },
  ];
  const run = (startsOn: string) => {
    const event = { name: `Feira E2E ${tag}`, startsOn, endsOn: startsOn };
    return ingest(scope, { events: [event], exhibitors }, event, true);
  };
  const totals = async () => Promise.all(["events", "companies", "participations", "opportunities", "match_reviews"]
    .map((t) => count(admin, t, { workspace_id: ws })));

  const first = `${year}-06-10`, moved = `${year}-07-15`;
  const initial = await run(first);
  const event = await oneRow<{ id: string; date_changed_at: string | null }>("events", { workspace_id: ws });
  const radarOpps = () => rows<{ company_id: string; approach_by: string | null }>(
    admin.from("opportunities").select("company_id,approach_by").eq("workspace_id", ws).eq("event_id", event.id));

  await check("2 ingestão sem erros, empresa existente vinculada pelo domínio", async () => {
    eq([initial.errors, initial.first_error], [0, ""]);
    eq(initial.companies_new, 1, "empresas novas");
    eq(await count(admin, "participations", { workspace_id: ws, company_id: known }), 1, "participação da existente");
  });
  await check("2 conta da parceira protegida: participa, sem oportunidade", async () => {
    eq(initial.blocked, 1, "bloqueadas");
    eq(await count(admin, "participations", { workspace_id: ws, company_id: guarded }), 1);
    eq(await count(admin, "opportunities", { workspace_id: ws, company_id: guarded }), 0);
  });
  await check("2 nome parecido vai para revisão, sem fundir", () => eq(initial.reviews, 1));
  await check("2 prazo de abordagem calculado", async () => {
    const list = await radarOpps();
    eq(list.length, 2, "oportunidades do radar");
    const want = approachBy({ eventStart: first, rules: op.rules }).date;
    ok(list.every((o) => o.approach_by === want), `esperado ${want}: ${JSON.stringify(list)}`);
  });
  await check("2 reexecução não duplica", async () => {
    const before = await totals();
    const again = await run(first);
    eq([again.errors, again.date_changes, again.participations_new, again.opportunities_new, again.companies_new], [0, 0, 0, 0, 0]);
    eq(await totals(), before, "contagens");
  });
  await check("2 mudança de data sinalizada e prazo recalculado", async () => {
    const before = await totals();
    const changed = await run(moved);
    eq([changed.errors, changed.date_changes], [0, 1]);
    ok((await oneRow<{ date_changed_at: string | null }>("events", { id: event.id })).date_changed_at, "sem sinalização");
    const want = approachBy({ eventStart: moved, rules: op.rules }).date;
    ok((await radarOpps()).every((o) => o.approach_by === want), `prazo não virou ${want}`);
    eq(await totals(), before, "contagens");
  });
}

export async function campaigns(op: Op) {
  const { owner, media, cm } = op.u;
  const ws = op.ws;
  const specs: Record<Channel, Record<string, unknown>> = {
    google_search: { geoTargetIds: ["2076"], languageId: "1014", cpcBidCents: 200, adGroups: [{
      name: "Grupo E2E", keywords: SUGGESTED_KEYWORDS, finalUrl: "https://example.invalid/oferta",
      headlines: ["Garrafas para eventos", "Brindes em atacado", "Peça sua cotação"],
      descriptions: ["Personalização para o seu evento.", "Orçamento sem compromisso."] }] },
    instagram: { destination: "website", linkUrl: "https://example.invalid/oferta", primaryText: "Brindes para eventos",
      headline: "Cotação", imageHash: "e2ehash", countries: ["BR"], ageMin: 18, ageMax: 65,
      publisher_platforms: ["instagram"], instagram_positions: ["stream", "story"] },
  };

  for (const channel of ["google_search", "instagram"] as const) {
    const t = (name: string) => `4 [${channel}] ${name}`;
    // "connected" sem token: o único bloqueio restante deve ser ALLOW_LIVE_ADS.
    const connection = await wrote(owner.db.from("connections").insert({
      workspace_id: ws, provider: channel === "google_search" ? "google_ads" : "instagram_ads",
      external_account_id: digits(), display_name: `Conta E2E ${channel}`, status: "connected",
    }).select("id"));
    const row = { channel, name: `Campanha ${channel} ${op.runId}`, connection_id: connection.id, daily_budget_cents: 5000, spec: specs[channel] };
    const { id } = await wrote(media.db.from("campaigns").insert({ ...row, workspace_id: ws, spec_hash: specHash(row) }).select("id"));
    const load = () => oneRow<CampaignRow>("campaigns", { id });
    const currentHash = async () => specHash(await load());
    const approve = (hash: string, db = owner.db, by = owner.id) => db.from("campaigns")
      .update({ spec_hash: hash, approved_hash: hash, approved_by: by, approved_at: new Date().toISOString(), status: "approved" })
      .eq("workspace_id", ws).eq("id", id).select("id");
    await check(t("rascunho válido"), async () => eq(validateCampaign(await load()), []));
    await check(t("mídia não aprova verba"), async () => raised(approve(await currentHash(), media.db, media.id), "Somente o proprietário aprova verba"));
    await check(t("gestão comercial não aprova verba"), async () => noRows(approve(await currentHash(), cm.db, cm.id)));
    await check(t("owner aprova"), async () => { await wrote(approve(await currentHash())); ok(approvalValid(await load()), "aprovação inválida"); });
    await check(t("simulação sem ALLOW_LIVE_ADS, nada publicado"), async () => {
      const result = await publishCampaign(owner.db, admin, ws, id);
      ok(!result.ok && result.message.startsWith("SIMULAÇÃO") && result.message.includes("ALLOW_LIVE_ADS"), result.message);
      const after = await load();
      eq([after.external_id, after.status], [null, "approved"]);
      eq(await count(admin, "campaign_changes", { workspace_id: ws, campaign_id: id }), 1, "registro da simulação");
    });
    await check(t("mídia não marca como ativa"), async () => raised(
      media.db.from("campaigns").update({ status: "active" }).eq("id", id).select("id"), "Publicação é feita pelo servidor"));
    await check(t("mídia não grava ID externo (0005)"), () => raised(
      media.db.from("campaigns").update({ external_id: "123" }).eq("id", id).select("id"), "gravados pelo servidor"));
    for (const [what, patch] of [["verba", { daily_budget_cents: 9000 }], ["nome (0005)", { name: `Renomeada ${op.runId}` }]] as const) {
      await check(t(`alterar ${what} invalida a aprovação`), async () => {
        await wrote(approve(await currentHash()));
        await wrote(media.db.from("campaigns").update(patch).eq("id", id).select("id"));
        const after = await load();
        eq([after.status, after.approved_hash, approvalValid(after)], ["draft", null, false]);
      });
    }
    if (channel === "instagram") {
      await check(t("posicionamento fora do Instagram é bloqueado"), async () => {
        const spec = { ...specs.instagram, publisher_platforms: ["instagram", "facebook"], facebook_positions: ["feed"] };
        await wrote(media.db.from("campaigns").update({ spec }).eq("id", id).select("id"));
        const problems = validateCampaign(await load()).join(" ");
        ok(problems.includes("exatamente Instagram") && problems.includes("facebook_positions"), problems);
        // Mesmo com o hash aprovado por fora da tela, a publicação continua bloqueada.
        await wrote(approve(await currentHash()));
        const result = await publishCampaign(owner.db, admin, ws, id);
        ok(!result.ok && result.message.includes("exatamente Instagram"), result.message);
        eq((await load()).external_id, null);
      });
    }
  }
}

export async function reactivation(op: Op) {
  const { owner, sales } = op.u;
  const ws = op.ws, tag = op.runId.slice(4);
  const phones = { optOut: phone(), reply: phone() };
  const data = [
    [`Delta Eventos ${tag}`, "Dora Descadastrada", phones.optOut, "10/03/2025", "Squeeze 500ml", "200"],
    [`Delta Eventos ${tag}`, "Dora Descadastrada", phones.optOut, "12/03/2026", "Squeeze 500ml", "250"],
    [`Epsilon Feiras ${tag}`, "Rui Responde", phones.reply, "05/06/2025", "Caneca", "100"],
  ];
  const map = autoMapping("orders", ["Empresa", "Contato", "Telefone", "Data do pedido", "Item", "Quantidade"]);
  const parsed = validateRows("orders", data, map);
  const batch = await wrote(owner.db.from("import_batches").insert({
    workspace_id: ws, kind: "orders", file_name: "e2e.csv", file_hash: op.runId, total_rows: data.length,
  }).select("id"));
  const imported = await importRows(owner.db, ws, batch.id, "orders", parsed.rows);
  await check("7 pedidos antigos importados sem duplicar na reimportação", async () => {
    eq([parsed.errors.length, imported.ok, imported.errors.length], [0, 3, 0], JSON.stringify(imported.errors));
    const again = await importRows(owner.db, ws, batch.id, "orders", parsed.rows);
    eq([again.ok, again.duplicates, again.errors.length], [0, 3, 0]);
    eq(await count(admin, "past_orders", { workspace_id: ws }), 3);
  });

  const contact = async (value: string) => (await oneRow<{ id: string }>("contacts", { workspace_id: ws, phone: value })).id;
  const optOut = await contact(phones.optOut), reply = await contact(phones.reply);
  await check("7 importação não concede permissão de WhatsApp", async () =>
    eq((await oneRow<{ whatsapp_permission: string }>("contacts", { id: reply })).whatsapp_permission, "unknown"));
  for (const [id, permission] of [[optOut, "opted_out"], [reply, "marketing"]]) {
    await wrote(sales.db.from("contacts").update({ whatsapp_permission: permission, permission_source: "e2e", permission_at: new Date().toISOString() })
      .eq("id", id).select("id"));
  }

  const queue = buildQueue(await loadOrders(owner.db, ws));
  await check("7 fila de reativação calculada do histórico", () => {
    eq(queue.length, 2, "itens");
    ok(queue.some((i) => i.contactId === optOut && i.kind === "recorrencia" && i.orders === 2), "sem recorrência");
  });
  await check("7 descadastrado fica fora da abordagem e da automação", async () => {
    const item = queue.find((i) => i.contactId === optOut)!;
    const d = await describeItem(owner.db, admin, ws, item);
    eq([d.manual, d.automation, d.why], [false, false, "Contato descadastrado"]);
    const block = await automationBlock(admin, ws, optOut, "marketing");
    ok(block?.includes("não receber"), `automationBlock: ${block}`);
  });

  const start = async (contactId: string) => {
    const r = await startSequence(admin, ws, { contactId, automationKind: "reactivation", dedupeKey: reactivationKey(contactId, op.runId) });
    ok(r.started, r.started ? "" : r.reason);
    return r.id;
  };
  const sequence = (id: string) => oneRow<{ status: string; stop_reason: string | null }>("sequences", { id });
  const outbound = () => count(admin, "messages", { workspace_id: ws, direction: "out" });
  await check("7 passo da automação não envia ao descadastrado", async () => {
    const id = await start(optOut), before = await outbound();
    const job: Job = { id: "e2e", workspace_id: ws, kind: "whatsapp_sequence_step", payload: { sequenceId: id, step: 0 }, attempts: 1, max_attempts: 1 };
    await sequenceStep(job, admin);
    const s = await sequence(id);
    eq(s.status, "stopped");
    ok(s.stop_reason?.includes("não receber"), `motivo: ${s.stop_reason}`);
    eq(await outbound(), before, "mensagens de saída");
  });
  await check("7 resposta do contato encerra a sequência", async () => {
    const id = await start(reply);
    eq((await inbound(op.phoneNumberId, phones.reply, "Oi, tenho interesse")).status, 200);
    const s = await sequence(id);
    eq([s.status, s.stop_reason], ["stopped", "Contato respondeu"]);
  });
  await check("7 mensagem SAIR descadastra e bloqueia a automação", async () => {
    eq((await inbound(op.phoneNumberId, phones.reply, "SAIR")).status, 200);
    eq((await oneRow<{ whatsapp_permission: string }>("contacts", { id: reply })).whatsapp_permission, "opted_out");
    ok((await automationBlock(admin, ws, reply, "marketing"))?.includes("não receber"), "não bloqueou");
  });
}
