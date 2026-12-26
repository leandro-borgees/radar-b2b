/** Dados INTEIRAMENTE FICTÍCIOS para abrir as telas: uma operação vazia e uma cheia. */
import type { PGlite } from "@electric-sql/pglite";
import { createHash } from "node:crypto";
import { DEFAULT_STAGES } from "../../src/modules/crm/types";
import { buildMaterial } from "../../src/modules/materials/templates";
import { PROCESS_CATALOG } from "../../src/modules/processes/catalog";
import { specSchema as processSchema } from "../../src/modules/processes/contract";
import { CATALOG as SKILLS } from "../../src/modules/skills/catalog";
import { USER } from "./fake-supabase";

export const TOKENS = { proposal: "token-ficticio-proposta-00000000", art: "token-ficticio-arte-000000000000", invite: "token-ficticio-convite-000000000000" };
const sha = (v: string) => createHash("sha256").update(v).digest("hex");
const day = (offset = 0) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const at = (offset = 0) => new Date(Date.now() + offset * 86_400_000).toISOString();
const F = "[FICTÍCIO]";

export async function seed(pg: PGlite) {
  async function ins(table: string, values: Record<string, unknown>) {
    const cols = Object.keys(values).map((c) => `"${c}"`).join(",");
    try {
      const r = await pg.query<Record<string, string>>(
        `insert into public.${table} (${cols}) select ${cols} from jsonb_populate_record(null::public.${table}, $1::text::jsonb) returning *`,
        [JSON.stringify(values)]);
      return r.rows[0];
    } catch (e) {
      throw new Error(`seed ${table}: ${(e as Error).message}`);
    }
  }
  await pg.query("insert into auth.users (id, email) values ($1,$2)", [USER.id, USER.email]);
  const org = await ins("organizations", { name: `${F} Organização` });
  async function workspace(slug: string, name: string) {
    const ws = await ins("workspaces", { organization_id: org.id, name, slug });
    await ins("memberships", { workspace_id: ws.id, user_id: USER.id, role: "owner" });
    const stages = [];
    for (const [i, s] of DEFAULT_STAGES.entries()) stages.push(await ins("funnel_stages", { workspace_id: ws.id, name: s.name, kind: s.kind, position: i + 1 }));
    return { ws: ws.id, stages };
  }
  // A primeira da lista é a escolhida sem cookie.
  const full = await workspace("ficticia-cheia", `${F} Gráfica Cheia`);
  const empty = await workspace("ficticia-vazia", `${F} Operação Vazia`);
  const w = full.ws;
  const add = (table: string, values: Record<string, unknown>) => ins(table, { workspace_id: w, ...values });
  const longName = `${F} Associação Comercial e Industrial de Expositores de Feiras e Eventos Corporativos da Zona Leste Ltda`;

  await add("radar_settings", { segments: ["feiras", "eventos"], regions: ["São Paulo"], priority_zones: ["leste"], goals: `${F} meta` });
  const partner = await add("partners", { name: `${F} Parceiro`, notes: "fictício" });
  const company = await add("companies", { name: longName, document: "00000000000191", domain: "empresa-ficticia.invalid", city: "São Paulo", state: "SP", segment: "eventos", zone: "leste", site_url: "https://empresa-ficticia.invalid" });
  const company2 = await add("companies", { name: `${F} Padaria`, city: "Barueri", state: "SP" });
  const contact = await add("contacts", { company_id: company.id, name: `${F} Maria Contato`, source: "manual", email: "maria.ficticia.com-um-endereco-bem-comprido@empresa-ficticia.invalid", phone: "5511900000000", whatsapp_permission: "marketing", status: "validated" });
  await add("contacts", { company_id: company2.id, name: `${F} João`, source: "manual", phone: "5511900000001" });
  await add("contact_evidence", { contact_id: contact.id, field: "email", value: contact.email, method: "manual", source_url: "https://empresa-ficticia.invalid/contato", confidence: 80 });
  const source = await add("event_sources", { name: `${F} Fonte`, kind: "public_list", url: "https://fonte-ficticia.invalid/eventos", health: "ok" });
  await add("source_runs", { source_id: source.id, status: "ok", finished_at: at(), stats: { events: 1 } });
  const event = await add("events", { source_id: source.id, series_key: "feira-ficticia", edition: "2027", name: `${F} Feira de Brindes`, city: "São Paulo", state: "SP", starts_on: day(60), ends_on: day(63), url: "https://fonte-ficticia.invalid/feira", list_status: "published", verified_at: at() });
  await add("participations", { event_id: event.id, company_id: company.id, role: "expositor", booth: "A1", evidence_url: "https://fonte-ficticia.invalid/feira", verified_at: at() });
  await add("match_reviews", { incoming: { name: `${F} Padaria Ltda`, company: `${F} Padaria Ltda` }, candidate_id: company2.id, dedupe_key: "rev-1" });
  const opp = await add("opportunities", { company_id: company.id, contact_id: contact.id, event_id: event.id, owner_id: USER.id, stage_id: full.stages[2].id, title: `${F} Kit para a feira de brindes com nome propositalmente muito comprido para testar quebra`, signal: "quote_received", signal_reason: "pedido fictício", next_action: "ligar", next_action_at: at(-1), score: 80, score_class: "A", score_coverage: 70, scored_at: at(), estimated_value_cents: 1234567, quantity: 500, inbound_at: at(-2) });
  await add("opportunities", { company_id: company2.id, stage_id: full.stages[0].id, title: `${F} Triagem`, signal_reason: "fictício", needs_triage: true });
  await add("opportunities", { company_id: company.id, stage_id: full.stages[6].id, title: `${F} Venda ganha`, signal_reason: "fictício", won_at: at(-30), owner_id: USER.id });
  await add("activities", { opportunity_id: opp.id, kind: "note", body: `${F} anotação`, actor_id: USER.id });
  await add("tasks", { opportunity_id: opp.id, title: `${F} retornar ligação`, assignee_id: USER.id, due_at: at(-1) });
  await add("touchpoints", { opportunity_id: opp.id, channel: "site", dedupe_key: "tp-1" });
  await add("lead_qualifications", { opportunity_id: opp.id, data: { quantidade: "500" }, missing: ["prazo"], summary: `${F} resumo`, suggested_reply: "Olá", needs_human: true, handoff_reason: "fictício" });
  await add("attachments", { opportunity_id: opp.id, storage_path: `${w}/anexos/arquivo.pdf`, file_name: "arquivo-ficticio.pdf", mime_type: "application/pdf", size_bytes: 1000 });

  const category = await add("categories", { slug: "canecas", name: `${F} Canecas`, position: 1 });
  const product = await add("products", { category_id: category.id, slug: "caneca", code: "F-001", name: `${F} Caneca`, description: "produto fictício", material: "cerâmica", variants: ["branca"], engraving_types: ["silk"], min_quantity: 50, published: true, available: true, photos: [`${w}/produtos/caneca.png`] });
  await add("product_commercials", { product_id: product.id, cost_cents: 800, price_tiers: [{ min_quantity: 50, unit_price_cents: 1800 }], min_margin_bps: 2000 });
  await add("kits", { name: `${F} Kit feira`, occasion: "feira", tier: "economy", items: [{ product_id: product.id, quantity: 1 }] });
  await add("landing_pages", { slug: "feira", title: `${F} Página de campanha`, body: "Texto fictício.", category_id: category.id, published: true });
  const request = await add("quote_requests", { protocol: "F-0001", public_ref: "ref-ficticia", idempotency_key: "qr-1", name: `${F} Visitante`, phone: "5511900000002", opportunity_id: opp.id, product_id: product.id, quantity: 100, origin: { utm_source: "teste" } });
  await add("attachments", { quote_request_id: request.id, storage_path: `${w}/pedidos/logo.png`, file_name: "logo.png", mime_type: "image/png", size_bytes: 100 });

  const quote = await add("quotes", { opportunity_id: opp.id, billed_by: `${F} Faturadora` });
  const version = await add("quote_versions", { quote_id: quote.id, version: 1, status: "draft", valid_until: day(30), items: [{ product_id: product.id, description: `${F} Caneca`, variant: "branca", engraving: "silk", quantity: 500, unit_price_cents: 1800 }], freight_cents: 1000, total_cents: 901000, delivery_estimate: day(20), supply_confirmed: true, published_at: at(-3) });
  await add("quote_version_costs", { quote_version_id: version.id, supply_cents: 400000, engraving_cents: 50000, margin_bps: 3000, min_margin_bps: 2000, lead_days: 15 });
  await pg.query("update quote_versions set status='approved' where id=$1", [version.id]);
  await add("proposal_links", { quote_id: quote.id, token_hash: sha(TOKENS.proposal), expires_at: at(10) });
  await add("proposal_decisions", { quote_version_id: version.id, decision: "approved", decided_by_name: `${F} Maria` });
  const art = await add("art_versions", { quote_id: quote.id, quote_version_id: version.id, version: 1, storage_path: `${w}/art/${quote.id}/${quote.id}.png`, status: "pending", token_hash: sha(TOKENS.art), token_expires_at: at(10) });
  await pg.query("update art_versions set status='approved', decided_at=now() where id=$1", [art.id]);
  const order = await add("production_orders", { quote_version_id: version.id, art_version_id: art.id, partner_id: partner.id, spec: { items: [{ description: `${F} Caneca`, quantity: 500 }] }, quantity: 500, due_on: day(10), delivery: "retirada", instructions: "fictício" });
  await add("production_events", { order_id: order.id, status: "awaiting_supply", actor_id: USER.id });
  await add("finance_entries", { quote_id: quote.id, kind: "invoiced", amount_cents: 901000 });

  const connection = await add("connections", { provider: "instagram_ads", external_account_id: "act_0", display_name: `${F} Conta demo`, status: "demo" });
  const wa = await add("connections", { provider: "whatsapp", external_account_id: "000", display_name: `${F} WhatsApp demo`, status: "demo", config: {} });
  const campaign = await add("campaigns", { connection_id: connection.id, channel: "instagram", name: `${F} Campanha`, daily_budget_cents: 2000, status: "draft", spec: {} });
  await add("campaign_changes", { campaign_id: campaign.id, change: { action: "create" }, actor_id: USER.id });
  await add("ad_authorizations", { connection_id: connection.id, campaign_id: campaign.id, actions: ["pause"], max_daily_budget_cents: 5000, expires_at: at(10) });
  await add("ad_metrics", { channel: "instagram", campaign_external_id: "1", day: day(-1), source: "demo", cost_cents: 1000, impressions: 100, clicks: 5 });
  await add("ad_search_terms", { campaign_external_id: "1", term: "brinde", day: day(-1), source: "demo", cost_cents: 100, clicks: 1, conversions: 0 });
  await add("ad_recommendations", { campaign_id: campaign.id, kind: "pause", title: `${F} recomendação`, evidence: "dados de demonstração", window_days: 7, sample_size: 10, dedupe_key: "rec-1", risk: "low", confidence: "low" });
  await add("conversion_events", { opportunity_id: opp.id, provider: "meta", kind: "sale_won", event_id: "ev-1", occurred_at: at(), status: "skipped", detail: "fictício" });
  await add("channel_configs", { channel: "instagram", status: "manual", monthly_cost_cents: 1000, link_url: "https://exemplo.invalid/campanha-com-endereco-muito-comprido-para-testar-quebra-de-linha" });

  const conv = await add("conversations", { connection_id: wa.id, contact_id: contact.id, opportunity_id: opp.id, assignee_id: USER.id, phone: "5511900000000", status: "needs_human", last_inbound_at: at() });
  await add("messages", { conversation_id: conv.id, direction: "in", body: `${F} mensagem recebida https://exemplo.invalid/um-link-muito-comprido-sem-espacos-para-testar-quebra-de-linha-no-celular`, status: "received" });
  await add("messages", { conversation_id: conv.id, direction: "out", body: `${F} resposta`, status: "blocked", status_detail: "envio real desligado", actor_id: USER.id });
  const template = await add("message_templates", { name: "retorno", body: "Olá {{1}}", kind: "quick_reply", category: "utility", internal_approved_at: at() });
  const automation = await add("automations", { kind: "proposal_followup", template_id: template.id, delay_hours: 24, max_steps: 2, enabled: false });
  await add("sequences", { automation_id: automation.id, contact_id: contact.id, opportunity_id: opp.id, dedupe_key: "seq-1", next_at: at(1) });
  await add("suppressions", { channel: "email", value: "parar@empresa-ficticia.invalid", reason: "pedido fictício" });
  const cadence = await add("cadences", { name: `${F} Cadência`, purpose: "prospecting", steps: [{ channel: "email", day: 0, title: "Oi", template: "Texto" }], active: true });
  const enrollment = await add("cadence_enrollments", { cadence_id: cadence.id, opportunity_id: opp.id, contact_id: contact.id, dedupe_key: "en-1", next_at: at(1) });
  await add("outreach_messages", { enrollment_id: enrollment.id, opportunity_id: opp.id, contact_id: contact.id, channel: "email", direction: "out", subject: "Oi", body: `${F} rascunho`, status: "draft" });
  await add("knowledge_entries", { topic: "prazo", question: "Qual o prazo?", answer: "Resposta fictícia.", source: "teste", audience: "public", approved_at: at() });
  await add("assistant_messages", { user_id: USER.id, role: "user", body: `${F} pergunta` });
  await add("assistant_messages", { user_id: USER.id, role: "assistant", body: `${F} resposta`, sources: [] });

  const task = await add("agent_tasks", { agent: "attendance", kind: "qualify", title: `${F} tarefa`, status: "waiting_approval", summary: "resumo fictício", created_by: USER.id });
  const run = await add("agent_runs", { task_id: task.id, agent: "attendance", config_version: 1, status: "ok", source: "rules", summary: "fictício", started_at: at(), finished_at: at(), evidence: [], actions: [] });
  await add("tool_calls", { run_id: run.id, tool: "ler", ok: true, detail: "fictício" });
  await add("approvals", { action_kind: "message.send", subject: "msg-1", title: `${F} aprovação`, content: { texto: "fictício" }, content_hash: "abc", expires_at: at(5), task_id: task.id });

  await add("signal_sources", { kind: "rss", name: `${F} RSS`, url: "https://fonte-ficticia.invalid/rss", health: "ok", collection_allowed: true, enabled: true });
  await add("signals", { kind: "exhibiting", company_name: longName, company_id: company.id, description: `${F} vai expor`, source_name: "teste", source_url: "https://fonte-ficticia.invalid/noticia", dedupe_key: "sg-1", city: "São Paulo", zone: "leste", occurs_on: day(30), confidence: 70, score: 60, evidence: "trecho fictício" });
  await add("calendar_events", { name: `${F} Dia do cliente`, year: 2027, month: 9, starts_on: "2027-09-15", category: "seasonal", source_name: "teste", date_status: "confirmed", lead_days: 45 });
  const competitor = await add("competitors", { name: `${F} Concorrente`, site_url: "https://concorrente-ficticio.invalid" });
  await add("competitor_observations", { competitor_id: competitor.id, kind: "price", title: `${F} preço`, source_url: "https://concorrente-ficticio.invalid/p", price_cents: 1500, observed_at: at() });
  const brief = await add("creative_briefs", { name: `${F} Briefing`, objective: "divulgar", audience: "expositores", channel: "instagram", product_id: product.id, campaign_id: campaign.id });
  const asset = await add("creative_assets", { brief_id: brief.id, kind: "post", source: "rules", format: "1:1", body: `${F} texto do criativo`, version: 1 });
  const mockup = await add("creative_assets", { quote_id: quote.id, kind: "mockup", source: "upload", storage_path: `${w}/mockups/m.png`, is_simulation: true, format: "1:1", version: 1 });

  const partnership = await add("partnerships", { company_id: company.id, name: `${F} Parceria`, kind: "events", dedupe_key: "pt-1", evidence_url: "https://empresa-ficticia.invalid", evidence: "fictícia", owner_id: USER.id, history: [] });
  await add("partnership_referrals", { partnership_id: partnership.id, opportunity_id: opp.id, note: "fictício" });
  const tender = await add("public_tenders", { external_id: "F-1", agency: `${F} Prefeitura`, object: "Aquisição fictícia de brindes", url: "https://pncp.gov.br/app/editais/0", kind: "edital", city: "São Paulo", state: "SP", closes_at: at(15), estimated_cents: 500000, items: [], requirements: [], unknowns: [], changes: [] });
  await add("retention_actions", { company_id: company.id, opportunity_id: opp.id, kind: "repurchase", due_on: day(0), title: `${F} recompra`, basis: "fictício", dedupe_key: "rt-1" });
  const batch = await add("import_batches", { kind: "orders", file_name: "pedidos-ficticios.csv", file_hash: "h1", status: "preview", mapping: {}, total_rows: 1, errors: [] });
  await add("past_orders", { company_id: company.id, contact_id: contact.id, batch_id: batch.id, ordered_on: day(-340), item: `${F} Caneca`, quantity: 100, amount_cents: 100000, external_key: "po-1" });
  await add("protected_accounts", { company_name: `${F} Conta protegida`, partner_id: partner.id });
  await add("experiments", { name: `${F} Experimento`, hypothesis: "fictícia", metric: "reply", variants: ["A", "B"], status: "running", started_at: at() });
  await add("strategy_changes", { area: "icp", before: {}, after: {}, reason: "fictício", proposed_by: "analyst" });
  await add("director_reports", { kind: "weekly", period_start: day(-7), content: {} });
  await add("invites", { email: "convidado@ficticio.invalid", role: "sales", token_hash: sha(TOKENS.invite), expires_at: at(5), created_by: USER.id });
  await add("audit_log", { actor_id: USER.id, action: "teste.semente", entity: "workspace", detail: {} });
  await add("jobs", { kind: "signals.collect", status: "failed", last_error: "erro fictício", attempts: 5 });

  // Telas do Radar 2.1: pesquisa registrada, alerta, tempo declarado, plano com semana e ciclo, parceiro a conferir.
  await add("research_runs", { request: `${F} empresas que vão expor em feiras de brindes corporativos na zona leste`, provider: "anthropic", model: "ficticio", status: "done", queries: ["expositores feira de brindes 2027"], results: [{ url: "https://noticia-ficticia.invalid/um-caminho-muito-comprido-sem-espacos-para-testar-quebra-de-linha-no-celular", title: "", publishedOn: day(-3), quotes: ["trechoficticiosemespacosmuitocompridoparatestarquebradelinhanocelularemtelaestreita"], companies: [longName] }], searches: 3, tokens: 1200, cost_micros: 4200, found: 1, added: 1 });
  await add("research_runs", { request: `${F} pedido que falhou`, provider: "anthropic", model: "ficticio", status: "error", error: "erro fictício" });
  await add("tasks", { title: `${F} alerta: o processamento automático não dá sinal há mais de uma hora`, kind: "system_alert" });
  await add("audit_log", { actor_id: USER.id, action: "operation_time", entity: "operation_time", detail: { day: day(0), activity: `${F} Responder leads e revisar propostas pendentes`, minutes: 30, method: "timed", intervention: "conferir preço", result: "enviado", baselineMinutes: 60 } });
  await add("director_reports", { kind: "daily", period_start: day(0), content: { priorities: [{ text: `${F} responder lead atrasado`, href: "/hoje", you: true }], risks: ["risco fictício"], week: { from: day(0), to: day(6), objectives: { goals: `${F} meta`, segments: ["feiras"], regions: ["São Paulo"] }, capacity: { perDay: 10, workDays: 5, perWeek: 50, overdueFollowups: 1, openTasks: 2, classA: 1, drafts: 1 }, quotas: { emailPerDay: 20, emailMode: "manual", whatsappPerDay: null }, budget: { spentCents: null, limitCents: null }, channels: [{ channel: "site", label: "Site", leads: 3, won: 1, contacts: 2, replies: 1, spentCents: null, action: "responder mais rápido" }] } } });
  const cycle = await add("agent_tasks", { agent: "director", kind: "director.cycle", title: "Ciclo comercial completo", status: "running", created_by: USER.id, output: { skipped: ["mídia (agente desligado)"] } });
  await add("agent_tasks", { agent: "attendance", kind: "qualify", title: `${F} etapa do ciclo`, status: "failed", error: "erro-ficticio-sem-espacos-muito-comprido-para-testar-quebra-de-linha-na-tabela-do-ciclo", parent_task_id: cycle.id, depends_on: [cycle.id] });
  await add("partnerships", { company_id: company2.id, name: `${F} Parceiro achado na web`, kind: "events", dedupe_key: "pt-2", evidence_url: "https://fonte-ficticia.invalid/parceiro", evidence: "A conferir na fonte. trecho fictício", history: [] });

  // Telas do Radar 3.0: uma linha por tela de detalhe e o mínimo para as listas não ficarem vazias.
  const skill = await add("skills", { slug: SKILLS[0].slug });
  const skillVersion = await add("skill_versions", { skill_id: skill.id, number: 1, content: SKILLS[0].spec, content_hash: "h", status: "published", published_at: at() });
  await add("skill_runs", { skill_id: skill.id, version_id: skillVersion.id, status: "no_ai", dry_run: true });
  const proc = await add("processes", { slug: PROCESS_CATALOG[0].slug });
  const procVersion = await add("process_versions", { process_id: proc.id, number: 1, content: processSchema.parse(PROCESS_CATALOG[0].spec), content_hash: "h" });
  const procTask = await add("agent_tasks", { agent: "director", kind: "process.run", title: `${F} execução de processo`, status: "done", created_by: USER.id });
  await add("process_runs", { process_id: proc.id, version_id: procVersion.id, task_id: procTask.id, trigger: "manual", slot: "s1", dry_run: true });
  await add("agent_tasks", { agent: "director", kind: "process.human", title: `${F} revisar abordagens`, status: "waiting_human", created_by: USER.id, parent_task_id: procTask.id, input: { step: PROCESS_CATALOG[0].spec.steps[0].key } });
  await add("quality_findings", { channel: "email", origin: "human", subject_id: "msg-1", content_hash: "h", result: "CORRIGIR", severity: "soft", status: "warned", findings: [{ rule: "promise", severity: "soft", evidence: `${F} entregamos amanhã`, fix: "Confirme o prazo antes de prometer." }] });
  await add("piece_publications", { asset_id: asset.id, channel: "instagram", scheduled_at: at(2), code: "pub-ficticio" });
  const meeting = await add("meetings", { title: `${F} Reunião de briefing`, company_id: company.id, contact_id: contact.id, opportunity_id: opp.id, consent_basis: "own_notes", consent_confirmed: true, consent_by: USER.id, purpose: "fictícia", retention_until: day(90), source: "notes", transcript_origin: "notes", status: "extracted", segments: [{ speaker: null, start: null, text: "Quer 500 canecas." }], facts_source: "rules",
    facts: (["proposed", "approved"] as const).map((status, i) => ({ id: `f${i}`, kind: "need", text: `${F} 500 canecas`, segment: 0, quote: "Quer 500 canecas.", at: null, speaker: null, quantity: 500, date: null, cents: null, uncertain: i === 0, status, applied: false })) });
  const feedback = await add("feedback_items", { source: "email", entry: "manual", dedupe_key: "fb-1", received_on: day(-2), rating: 2, author_label: `${F} Maria`, body: `${F} a entrega atrasou um dia`, contact_id: contact.id, opportunity_id: opp.id, category: "delay", sentiment: "negative", urgency: "high", confidence: "low" });
  await add("feedback_replies", { feedback_id: feedback.id, body: `${F} resposta em rascunho` });
  const content = buildMaterial("event_checklist", { brand: { name: `${F} Gráfica`, whatsapp: null, site: "https://empresa-ficticia.invalid" }, products: [], kits: [], events: [], today: day() });
  const material = await add("materials", { type: "event_checklist", slug: "checklist", version: 1, title: content.title, content, content_hash: "h", as_of: day(), status: "published", approved_by: USER.id, approved_at: at(), published_at: at() });
  const landing = (await pg.query<{ id: string }>("select id from landing_pages limit 1")).rows[0].id;
  const landingVersion = await add("landing_page_versions", { page_id: landing, number: 1, content: { title: `${F} Página de campanha`, body: "Texto fictício.", category_id: category.id } });
  await add("landing_page_versions", { page_id: landing, number: 2, content: { title: `${F} Página de campanha, segunda versão`, body: "Outro texto fictício.", category_id: category.id } });
  await add("landing_approvals", { page_id: landing, version_id: landingVersion.id });
  await pg.query("update landing_pages set published_version_id = $1 where id = $2", [landingVersion.id, landing]);
  const plan = await add("seasonal_plans", { event_name: `${F} Dia do cliente`, edition: 2027, target_date: "2027-09-15", windows: {} });
  await add("seasonal_steps", { plan_id: plan.id, key: "arte", title: `${F} aprovar arte`, position: 1, due_on: day(20) });
  await add("company_memory", { company_id: company.id, kind: "preference", key: "cor", value: `${F} prefere azul`, source_type: "manual" });
  await add("editorial_items", { day: day(3), theme: `${F} brindes para feiras`, objective: "awareness", channel: "instagram", product_id: product.id });

  const ids = {
    skill: skill.id, process: proc.id, meeting: meeting.id, feedback: feedback.id, material: material.id, version: landingVersion.id,
    company: company.id, contact: contact.id, event: event.id, source: source.id, opp: opp.id, product: product.id, quote: quote.id,
    order: order.id, campaign: campaign.id, conv: conv.id, message: "", task: task.id, brief: brief.id, asset: asset.id, mockup: mockup.id,
    art: art.id, partnership: partnership.id, tender: tender.id, batch: batch.id, page: "",
    anexo: (await pg.query<{ id: string }>("select id from attachments where opportunity_id=$1", [opp.id])).rows[0].id,
  };
  ids.page = (await pg.query<{ id: string }>("select id from landing_pages limit 1")).rows[0].id;
  return { full: w, empty: empty.ws, ids };
}
