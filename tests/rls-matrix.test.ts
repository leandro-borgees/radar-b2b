/**
 * Matriz de RLS das tabelas e RPCs criadas a partir da migração 0011, por papel e por operação.
 * O esperado vem da intenção (apply_rls, políticas removidas, gatilhos, telas e documentação).
 * As permissões que sobravam foram fechadas pela 0020 e têm casos próprios no fim.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { asUser, freshDb, MIGRATIONS, seedWorkspace } from "./db-harness";

const ROLES = ["owner", "commercial_manager", "sales", "media", "production", "finance", "partner"] as const;
type Role = (typeof ROLES)[number];
/** Membros da operação A, mais quem não deve enxergar nada dela. */
const OUTSIDERS = ["sem_vinculo", "revogado", "anonimo"] as const;
type Actor = Role | (typeof OUTSIDERS)[number];
const ACTORS: Actor[] = [...ROLES, ...OUTSIDERS];

const O: Role[] = ["owner"];
const M: Role[] = ["owner", "commercial_manager"];
const C: Role[] = [...M, "sales"];
const OM: Role[] = ["owner", "media"];
const CM: Role[] = [...C, "media"];
const NONE: Role[] = [];

type Ctx = Record<"ws" | "company" | "contact" | "stage" | "opportunity" | "connection" | "campaign" | "product"
  | "competitor" | "cadence" | "enrollment" | "task" | "run" | "source" | "partnership" | "experiment" | "authorization" | "skill" | "skillVersion" | "process" | "processVersion" | "plan" | "material" | "landingPage" | "landingVersion" | "landingVersionB" | "landingExperiment" | "asset" | "feedback" | "reply" | "resource" | "quote" | "user" | "productB", string>;
type Spec = {
  read: Role[]; insert: Role[]; update: Role[]; delete: Role[];
  /** Linha válida; `n` diferencia as colunas únicas. */
  row: (c: Ctx, n: string) => Record<string, unknown>;
};
/** Colunas sem chave estrangeira: valor estável por `n`, para não contarem como referência. */
const fixedId = (n: string) => `00000000-0000-4000-8000-${Buffer.from(n).toString("hex").slice(-12).padStart(12, "0")}`;
const spec = (read: Role[], write: Role[], row: Spec["row"], over: Partial<Spec> = {}): Spec =>
  ({ read, insert: write, update: write, delete: write, row, ...over });

/** A ordem importa: pais antes dos filhos (a chave em Ctx é preenchida com o id da linha semeada). */
const TABLES: Record<string, Spec & { as?: keyof Ctx; rows?: number }> = {
  radar_settings: spec([...C, "media", "finance"], M, (c) => ({ workspace_id: c.ws }), { delete: NONE }),
  wallet_settings: spec(C, O, (c) => ({ workspace_id: c.ws }), { delete: NONE }),
  emergency_stops: spec([...C, "media", "production", "finance"], O, (c) => ({ workspace_id: c.ws }), { delete: NONE }),
  agent_configs: spec(C, O, (c, n) => ({ workspace_id: c.ws, agent: `a_${n}`.replace(/[^a-z_]/g, "_").slice(0, 30) }), { delete: NONE }),
  agent_tasks: { ...spec(C, NONE, (c, n) => ({ workspace_id: c.ws, agent: "research", kind: "k", title: `Tarefa ${n}` })), as: "task" },
  agent_runs: { ...spec(C, NONE, (c) => ({ workspace_id: c.ws, task_id: c.task, agent: "research", config_version: 1 })), as: "run" },
  tool_calls: spec(M, NONE, (c) => ({ workspace_id: c.ws, run_id: c.run, tool: "companies.read", ok: true })),
  agent_memory: spec(M, NONE, (c, n) => ({ workspace_id: c.ws, agent: "research", key: n, value: "{}", source: "teste" })),
  approvals: spec(M, NONE, (c) => ({ workspace_id: c.ws, action_kind: "ads.change", subject: "s", title: "t", content: "{}", content_hash: "h", expires_at: "2099-01-01" })),
  // Leitura só das próprias conversas: a linha semeada é do proprietário. Ver também o teste específico.
  assistant_messages: spec(O, NONE, (c) => ({ workspace_id: c.ws, user_id: c.user, role: "user", body: "oi" })),
  signal_sources: { ...spec(C, M, (c, n) => ({ workspace_id: c.ws, kind: "rss", name: `Fonte ${n}` })), as: "source" },
  calendar_events: spec(CM, M, (c, n) => ({ workspace_id: c.ws, name: `Data ${n}`, year: 2027, month: 3, source_name: "teste" })),
  competitors: { ...spec(CM, M, (c, n) => ({ workspace_id: c.ws, name: `Concorrente ${n}` })), as: "competitor" },
  competitor_observations: spec(CM, C, (c) => ({ workspace_id: c.ws, competitor_id: c.competitor, kind: "product", title: "t", source_url: "https://exemplo.invalid" })),
  contact_evidence: spec(C, C, (c) => ({ workspace_id: c.ws, contact_id: c.contact, field: "email", value: "a@b.invalid", method: "teste" }), { update: NONE, delete: NONE }),
  suppressions: spec(C, C, (c, n) => ({ workspace_id: c.ws, channel: "email", value: `${n}@teste.invalid`, reason: "pedido" }), { update: NONE, delete: NONE }),
  cadences: { ...spec(C, M, (c, n) => ({ workspace_id: c.ws, name: `Cadência ${n}`, purpose: "prospecting" }), { delete: NONE }), as: "cadence" },
  cadence_enrollments: {
    // A linha semeada fica "stopped" para não colidir com o índice de uma cadência aberta por oportunidade.
    ...spec(C, C, (c, n) => ({ workspace_id: c.ws, cadence_id: c.cadence, opportunity_id: c.opportunity, contact_id: c.contact, status: "stopped", dedupe_key: n }), { delete: NONE }),
    as: "enrollment",
  },
  outreach_messages: spec(C, C, (c) => ({ workspace_id: c.ws, enrollment_id: c.enrollment, opportunity_id: c.opportunity, contact_id: c.contact, channel: "email", body: "corpo" }), { delete: NONE }),
  knowledge_entries: spec(C, M, (c) => ({ workspace_id: c.ws, topic: "prazo", answer: "resposta", source: "teste" })),
  lead_qualifications: spec(C, C, (c) => ({ workspace_id: c.ws, opportunity_id: c.opportunity })),
  channel_configs: spec([...CM, "finance"], [...M, "media"], (c, n) => ({ workspace_id: c.ws, channel: `c_${n}`.replace(/[^a-z_]/g, "_").slice(0, 30) })),
  touchpoints: spec(CM, NONE, (c, n) => ({ workspace_id: c.ws, opportunity_id: c.opportunity, channel: "email", dedupe_key: n })),
  company_memory: { ...spec(C, C, (c, n) => ({ workspace_id: c.ws, company_id: c.company, kind: "fact", key: n, value: "v", source_type: "manual" })), delete: M },
  google_writes: spec(M, NONE, (c) => ({ workspace_id: c.ws, connection_id: c.connection, kind: "gmail_draft", payload_hash: "h", created_by: c.user })),
  ad_external_campaigns: spec(M, NONE, (c, n) => ({ workspace_id: c.ws, connection_id: c.connection, external_id: n, name: n, status: "paused" })),
  connector_resources: { ...spec(M, NONE, (c, n) => ({ workspace_id: c.ws, connection_id: c.connection, kind: "label", external_id: n, name: n })), as: "resource" },
  connector_items: spec(M, NONE, (c, n) => ({ workspace_id: c.ws, connection_id: c.connection, resource_id: c.resource, kind: "message", external_id: n, title: "t" })),
  meetings: spec(C, NONE, (c) => ({ workspace_id: c.ws, title: "t", consent_basis: "own_notes", consent_confirmed: true, purpose: "p", retention_until: "2099-01-01", source: "notes" })),
  company_memory_settings: spec(C, M, (c, n) => ({ workspace_id: c.ws, company_id: n === "seed" ? c.company : null })),
  kit_recommendations: spec(C, C, (c, n) => ({ workspace_id: c.ws, opportunity_id: c.opportunity, total_cents: 1, dedupe_key: n }), { delete: NONE }),
  ad_search_terms: spec([...M, "media", "finance"], OM, (c, n) => ({ workspace_id: c.ws, campaign_external_id: "1", term: n, day: "2026-01-01", source: "file" })),
  ad_authorizations: { ...spec([...M, "media"], O, (c) => ({ workspace_id: c.ws, connection_id: c.connection, campaign_id: c.campaign, actions: "{pause}", max_daily_budget_cents: 100, expires_at: "2099-01-01" }), { delete: NONE }), as: "authorization" },
  ad_budget_reservations: spec([...M, "media"], NONE, (c, n) => ({ workspace_id: c.ws, connection_id: c.connection, campaign_id: c.campaign, authorization_id: c.authorization, approval_id: fixedId(n), action: "pause", external_id: "1", status: "applied" })),
  ad_recommendations: spec([...M, "media"], OM, (c, n) => ({ workspace_id: c.ws, campaign_id: c.campaign, kind: "k", title: "t", window_days: 7, sample_size: 1, dedupe_key: n })),
  creative_briefs: spec(CM, CM, (c, n) => ({ workspace_id: c.ws, name: `Briefing ${n}`, objective: "o", audience: "a", channel: "email", product_id: c.product, campaign_id: c.campaign })),
  creative_assets: { ...spec(CM, CM, (c) => ({ workspace_id: c.ws, kind: "ad_text", body: "texto", source: "rules" })), as: "asset" },
  product_commercials: spec([...C, "finance"], M, (c) => ({ workspace_id: c.ws, product_id: c.product, cost_cents: 100 })),
  product_supply: spec([...C, "finance"], M, (c) => ({ workspace_id: c.ws, product_id: c.product, kind: "product" })),
  product_supplier_costs: spec([...C, "finance"], M, (c, n) => ({ workspace_id: c.ws, product_id: c.product, supplier: n, version: 1, min_quantity: 1, cost_cents: 100 }), { update: NONE, delete: NONE }),
  kit_compatibility: spec([...C, "finance"], M, (c) => ({ workspace_id: c.ws, product_a: c.product, product_b: c.productB, reason: "não combina" })),
  kits: spec(CM, C, (c, n) => ({ workspace_id: c.ws, name: `Kit ${n}`, occasion: "natal", tier: "economy" })),
  partnerships: { ...spec(C, C, (c, n) => ({ workspace_id: c.ws, company_id: c.company, name: `Parceiro ${n}`, kind: "events", dedupe_key: n }), { delete: NONE }), as: "partnership" },
  partnership_referrals: spec(C, C, (c) => ({ workspace_id: c.ws, partnership_id: c.partnership, opportunity_id: c.opportunity })),
  public_tenders: spec(C, C, (c, n) => ({ workspace_id: c.ws, external_id: n, agency: "órgão", object: "brindes", url: "https://exemplo.invalid", opportunity_id: c.opportunity }), { delete: NONE }),
  retention_actions: spec(C, C, (c, n) => ({ workspace_id: c.ws, company_id: c.company, opportunity_id: c.opportunity, kind: "repurchase", due_on: "2027-01-01", title: "t", basis: "b", dedupe_key: n }), { delete: NONE }),
  experiments: { ...spec(CM, M, (c, n) => ({ workspace_id: c.ws, name: `Experimento ${n}`, hypothesis: "h", metric: "reply", variants: '["a","b"]' }), { delete: NONE }), as: "experiment" },
  experiment_assignments: spec(C, C, (c) => ({ workspace_id: c.ws, experiment_id: c.experiment, opportunity_id: c.opportunity, variant: "a" }), { update: NONE, delete: NONE }),
  strategy_changes: spec(M, O, (c) => ({ workspace_id: c.ws, area: "icp", before: "{}", after: "{}", reason: "r", proposed_by: "p" }), { delete: NONE }),
  research_runs: spec(C, C, (c) => ({ workspace_id: c.ws, request: "pedido", provider: "anthropic", model: "m", status: "done" }), { update: NONE, delete: NONE }),
  skills: { ...spec(C, NONE, (c, n) => ({ workspace_id: c.ws, slug: `s-${n}`.replace(/[^a-z0-9-]/g, "-") })), as: "skill" },
  skill_versions: { ...spec(C, NONE, (c, n) => ({ workspace_id: c.ws, skill_id: c.skill, number: n === "seed" ? 1 : 2, content: "{}", content_hash: "h" })), as: "skillVersion" },
  skill_runs: spec(C, NONE, (c) => ({ workspace_id: c.ws, skill_id: c.skill, version_id: c.skillVersion, status: "ok" })),
  processes: { ...spec(C, NONE, (c, n) => ({ workspace_id: c.ws, slug: `p-${n}`.replace(/[^a-z0-9-]/g, "-") })), as: "process" },
  process_versions: { ...spec(C, NONE, (c, n) => ({ workspace_id: c.ws, process_id: c.process, number: n === "seed" ? 1 : 2, content: "{}", content_hash: "h" })), as: "processVersion" },
  process_runs: spec(C, NONE, (c, n) => ({ workspace_id: c.ws, process_id: c.process, version_id: c.processVersion, trigger: "manual", slot: n })),
  seasonal_plans: { ...spec(CM, NONE, (c, n) => ({ workspace_id: c.ws, event_name: n, edition: 2027, target_date: "2027-01-01", windows: "{}" })), as: "plan" },
  seasonal_links: spec(CM, NONE, (c, n) => ({ workspace_id: c.ws, plan_id: c.plan, kind: "brief", key: n })),
  seasonal_steps: spec(CM, NONE, (c, n) => ({ workspace_id: c.ws, plan_id: c.plan, key: n, title: "t", position: 0, due_on: "2027-01-01" })),
  materials: { ...spec(CM, NONE, (c, n) => ({ workspace_id: c.ws, type: "gift_guide", slug: "guia", version: n === "seed" ? 1 : 2, title: "t", content: "{}", content_hash: "h", as_of: "2027-01-01" })), as: "material" },
  material_downloads: spec(C, NONE, (c, n) => ({ workspace_id: c.ws, material_id: c.material, slug: "guia", idempotency_key: n })),
  brand_profiles: spec(CM, NONE, (c, n) => ({ workspace_id: c.ws, voice: n })),
  editorial_items: spec(CM, NONE, (c) => ({ workspace_id: c.ws, day: "2027-01-01", theme: "tema", objective: "awareness", channel: "email" })),
  piece_publications: spec(CM, NONE, (c, n) => ({ workspace_id: c.ws, asset_id: c.asset, channel: `c-${n}`, scheduled_at: "2027-01-01", code: n })),
  feedback_items: { ...spec(C, NONE, (c, n) => ({ workspace_id: c.ws, source: "email", entry: "manual", dedupe_key: n, received_on: "2026-01-01", body: "b", category: "other", sentiment: "neutral", urgency: "low", confidence: "low" })), as: "feedback" },
  feedback_replies: { ...spec(C, NONE, (c) => ({ workspace_id: c.ws, feedback_id: c.feedback, body: "b" })), as: "reply" },
  // "failed" fica fora do índice de entrega viva.
  social_deliveries: spec(C, NONE, (c) => ({ workspace_id: c.ws, reply_id: c.reply, connection_id: c.connection, target_id: "t", payload_hash: "h", state: "failed", approved_by: c.user, expires_at: "2027-01-01" })),
  feedback_testimonials: spec(C, NONE, (c) => ({ workspace_id: c.ws, feedback_id: c.feedback, quote: "b", consent_note: "c" })),
  director_reports: spec(M, NONE, (c) => ({ workspace_id: c.ws, kind: "daily", period_start: "2026-01-01", content: "{}" })),
  director_briefings: spec(M, NONE, (c) => ({ workspace_id: c.ws, kind: "daily", period_start: "2026-01-01", content: "{}" })),
  director_items: spec(M, NONE, (c, n) => ({ workspace_id: c.ws, day: "2026-01-01", key: n, title: "t", href: "/x", score: 1, next_action: "a" })),
  quality_findings: spec(M, NONE, (c, n) => ({ workspace_id: c.ws, channel: "email", origin: "human", subject_id: n, content_hash: "h", result: "APROVADO", severity: "soft", status: "warned" })),
  landing_page_versions: { ...spec([...C, "media"], [...M, "media"], (c, n) => ({ workspace_id: c.ws, page_id: c.landingPage, number: n === "seed" ? 1 : 2, content: "{}" }), { update: NONE, delete: NONE }), as: "landingVersion", rows: 2 },
  landing_approvals: spec([...C, "media"], M, (c, n) => ({ workspace_id: c.ws, page_id: c.landingPage, version_id: n === "seed" ? c.landingVersionB : c.landingVersion }), { update: NONE, delete: NONE }),
  landing_publications: spec([...C, "media"], [...M, "media"], (c) => ({ workspace_id: c.ws, page_id: c.landingPage, action: "unpublish" }), { update: NONE, delete: NONE }),
  landing_experiments: { ...spec([...C, "media"], [...M, "media"], (c, n) => ({ workspace_id: c.ws, page_id: c.landingPage, hypothesis: "hipótese de teste", version_a: c.landingVersion, version_b: c.landingVersionB, min_sample: 50, status: n === "seed" ? "running" : "stopped" })), as: "landingExperiment" },
  landing_blocks: spec([...C, "media"], [...M, "media"], (c, n) => ({ workspace_id: c.ws, name: `bloco-${n}` })),
  landing_redirects: spec([...C, "media"], [...M, "media"], (c, n) => ({ workspace_id: c.ws, from_slug: `antigo-${n.replace(/[^a-z0-9]/g, "-")}`, reason: "removed" })),
  material_visits: spec([...C, "media"], NONE, (c, n) => ({ workspace_id: c.ws, material_id: c.material, slug: "guia", day: n === "seed" ? "2027-01-01" : "2027-01-02" })),
  landing_events: spec([...C, "media"], NONE, (c, n) => ({ workspace_id: c.ws, page_id: c.landingPage, variant: "a", visitor: n, kind: "view" })),
  revenue_goals: spec([...M, "finance"], M, (c, n) => ({ workspace_id: c.ws, month: `${2000 + [...n].reduce((t, x) => t + x.charCodeAt(0), 0)}-01-01`, target_cents: 100 })),
  simulator_scenarios: spec([...M, "finance"], M, (c, n) => ({ workspace_id: c.ws, name: `c-${n}`, kind: "goal", inputs: "{}" })),
  quote_product_links: spec([...C, "finance"], NONE, (c) => ({ workspace_id: c.ws, quote_id: c.quote, product_id: c.product })),
  margin_policies: spec([...C, "finance"], O, (c, n) => ({ workspace_id: c.ws, name: `Regra ${n}`, min_margin_bps: 3000, segment: "teste" })),
  media_reviews: spec([...C, "media"], NONE, (c, n) => ({ workspace_id: c.ws, asset_id: c.asset, storage_path: n, file_hash: "h", reviewed_by: c.user })),
  // subject_id aponta para tipos diferentes: sem chave estrangeira, guarda só o identificador.
  post_checks: spec(M, NONE, (c, n) => ({ workspace_id: c.ws, rule: n, subject_type: "job", subject_id: "00000000-0000-0000-0000-000000000001", severity: "soft" })),
  revenue_exclusions: spec([...C, "media", "finance"], M, (c) => ({ workspace_id: c.ws, opportunity_id: c.opportunity, reason: "test" })),
};

/** RPCs: quem pode executar pela API autenticada. "service" = só o servidor. */
const RPCS = {
  decide_approval: "owner",
  revoke_approvals: "owner",
  consume_approval: "service",
  claim_agent_task: "service",
  reserve_ai_tokens: "service",
  settle_uncertain_ad_change: "service",
  publish_skill_version: "service",
  respond_proposal: "service",
  is_company_protected: "member",
  publish_landing_version: "editor",
  unpublish_landing: "editor",
  rename_landing: "editor",
  count_material_visit: "service",
} as const;

let pg: PGlite, A: Ctx, B: Ctx, ownerB: string;
const users = {} as Record<Role | "sem_vinculo" | "revogado", string>;

const one = async (sql: string, params: unknown[] = []) => (await pg.query<{ id: string }>(sql, params)).rows[0].id;
function insertSql(table: string, row: Record<string, unknown>) {
  const cols = Object.keys(row);
  return { sql: `insert into ${table} (${cols.join(",")}) values (${cols.map((_, i) => `$${i + 1}`)})`, params: Object.values(row) };
}
const insert = (table: string, row: Record<string, unknown>) => {
  const q = insertSql(table, row);
  return pg.query<{ id: string }>(`${q.sql} returning *`, q.params);
};

/** Roda como o ator dentro de uma transação desfeita no fim. */
async function as<T>(actor: Actor | { id: string }, fn: () => Promise<T>): Promise<T> {
  const run = async () => {
    await pg.exec("begin");
    try { return await fn(); }
    finally { await pg.exec("rollback"); }
  };
  if (actor === "anonimo") {
    await pg.exec("set request.jwt.claim.sub = ''; set role anon;");
    try { return await run(); }
    finally { await pg.exec("reset role;"); }
  }
  return asUser(pg, typeof actor === "string" ? users[actor] : actor.id, run);
}

/** true = a política deixou; false = barrou. Qualquer outro erro é problema do próprio teste. */
async function allowed(actor: Actor | { id: string }, sql: string, params: unknown[], needRow: boolean) {
  return as(actor, async () => {
    try {
      const r = await pg.query(sql, params);
      return needRow ? r.rows.length > 0 : true;
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === "42501") return false;
      // Violação de unicidade só é verificada depois do WITH CHECK: a política deixou passar.
      if (code === "23505") return true;
      throw e;
    }
  });
}
const visible = (actor: Actor, table: string, ws: string) =>
  as(actor, async () => (await pg.query(`select 1 from ${table} where workspace_id = $1`, [ws])).rows.length);

async function seed(ws: string, slug: string, user: string): Promise<Ctx> {
  const c = { ws, user } as Ctx;
  c.company = await one("insert into companies (workspace_id, name) values ($1,'Empresa') returning id", [ws]);
  c.contact = await one("insert into contacts (workspace_id, company_id, name, source) values ($1,$2,'Contato','teste') returning id", [ws, c.company]);
  c.stage = await one("insert into funnel_stages (workspace_id, name, position) values ($1,'Novo',1) returning id", [ws]);
  c.opportunity = await one(
    "insert into opportunities (workspace_id, company_id, contact_id, stage_id, title, signal_reason) values ($1,$2,$3,$4,'Op','teste') returning id",
    [ws, c.company, c.contact, c.stage]);
  c.connection = await one(
    "insert into connections (workspace_id, provider, external_account_id, display_name) values ($1,'google_ads',$2,'Conta') returning id", [ws, slug]);
  c.campaign = await one(
    "insert into campaigns (workspace_id, connection_id, channel, name, daily_budget_cents) values ($1,$2,'google_search','Campanha',100) returning id",
    [ws, c.connection]);
  c.product = await one("insert into products (workspace_id, slug, name) values ($1,'caneca','Caneca') returning id", [ws]);
  c.productB = await one("insert into products (workspace_id, slug, name) values ($1,'garrafa','Garrafa') returning id", [ws]);
  c.quote = await one("insert into quotes (workspace_id, opportunity_id, billed_by) values ($1,$2,'b') returning id", [ws, c.opportunity]);
  c.landingPage = await one("insert into landing_pages (workspace_id, slug, title) values ($1,'pagina','Página') returning id", [ws]);
  c.landingVersionB = await one("insert into landing_page_versions (workspace_id, page_id, number, content) values ($1,$2,99,'{}') returning id", [ws, c.landingPage]);
  for (const [table, s] of Object.entries(TABLES)) {
    const r = await insert(table, s.row(c, "seed"));
    if (s.as) c[s.as] = r.rows[0].id;
  }
  return c;
}

beforeAll(async () => {
  pg = await freshDb();
  const a = await seedWorkspace(pg, "matriz-a");
  const b = await seedWorkspace(pg, "matriz-b");
  users.owner = a.user;
  ownerB = b.user;
  const partner = await one("insert into partners (workspace_id, name) values ($1,'Fábrica') returning id", [a.ws]);
  for (const who of [...ROLES.slice(1), "sem_vinculo", "revogado"] as const) {
    users[who] = crypto.randomUUID();
    await pg.query("insert into auth.users (id, email) values ($1,$2)", [users[who], `${who}@teste.invalid`]);
    if (who === "sem_vinculo") continue;
    await pg.query("insert into memberships (workspace_id, user_id, role, partner_id, revoked_at) values ($1,$2,$3,$4,$5)",
      [a.ws, users[who], who === "revogado" ? "owner" : who, who === "partner" ? partner : null, who === "revogado" ? "2026-01-01" : null]);
  }
  A = await seed(a.ws, "conta-a", a.user);
  B = await seed(b.ws, "conta-b", b.user);
}, 120_000);

describe("cobertura", () => {
  const sql = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql") && f >= "0011")
    .map((f) => readFileSync(join(MIGRATIONS, f), "utf8")).join("\n");
  const names = (re: RegExp) => [...sql.matchAll(re)].map((m) => m[1].toLowerCase()).sort();

  it("toda tabela nova está na matriz", () => {
    expect(names(/create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?(\w+)/gi)).toEqual(Object.keys(TABLES).sort());
  });

  it("toda RPC nova está na matriz", () => {
    // "create or replace" numa migração posterior repete o nome.
    expect([...new Set(names(/create\s+(?:or\s+replace\s+)?function\s+public\.(\w+)/gi))]).toEqual(Object.keys(RPCS).sort());
  });

  it("toda tabela nova tem RLS ligada", async () => {
    const off = await pg.query<{ relname: string }>(
      "select relname from pg_class where relnamespace = 'public'::regnamespace and relname = any($1) and not relrowsecurity",
      [`{${Object.keys(TABLES)}}`]);
    expect(off.rows).toEqual([]);
  });
});

describe.each(Object.entries(TABLES))("%s", (table, s) => {
  it("leitura por papel", async () => {
    const got: Record<string, number> = {};
    for (const actor of ACTORS) got[actor] = await visible(actor, table, A.ws);
    expect(got).toEqual(Object.fromEntries(ACTORS.map((a) => [a, s.read.includes(a as Role) ? s.rows ?? 1 : 0])));
  });

  it("inserir, alterar e apagar por papel", async () => {
    const got: Record<string, string> = {}, want: Record<string, string> = {};
    for (const actor of ACTORS) {
      const ins = insertSql(table, s.row({ ...A, user: actor === "anonimo" ? A.user : users[actor] }, `novo-${actor}`));
      const flags = [
        await allowed(actor, ins.sql, ins.params, false),
        await allowed(actor, `update ${table} set workspace_id = workspace_id where workspace_id = $1 returning 1`, [A.ws], true),
        await allowed(actor, `delete from ${table} where workspace_id = $1 returning 1`, [A.ws], true),
      ];
      got[actor] = flags.map((f, i) => (f ? "IUD"[i] : "-")).join("");
      want[actor] = [s.insert, s.update, s.delete].map((r, i) => (r.includes(actor as Role) ? "IUD"[i] : "-")).join("");
    }
    expect(got).toEqual(want);
  });

  it("isolamento: nenhuma operação lê nem escreve na outra", async () => {
    for (const [who, other] of [["owner", B], [{ id: "B" }, A]] as const) {
      const actor = typeof who === "string" ? who : { id: ownerB };
      await as(actor, async () => {
        expect((await pg.query(`select 1 from ${table} where workspace_id = $1`, [other.ws])).rows).toEqual([]);
      });
      const ins = insertSql(table, s.row(other, "invasor"));
      expect(await allowed(actor, ins.sql, ins.params, false), "insert").toBe(false);
      expect(await allowed(actor, `update ${table} set workspace_id = workspace_id where workspace_id = $1 returning 1`, [other.ws], true), "update").toBe(false);
      expect(await allowed(actor, `delete from ${table} where workspace_id = $1 returning 1`, [other.ws], true), "delete").toBe(false);
    }
  });

  it("isolamento: linha da operação A não aponta para registro da B", async () => {
    const crossed = s.row({ ...B, ws: A.ws, user: A.user }, "cruzado");
    const own = s.row(A, "cruzado");
    // Só colunas que são referência a um registro da operação.
    for (const column of Object.keys(own).filter((k) => k !== "user_id" && k.endsWith("_id") && crossed[k] !== own[k])) {
      const q = insertSql(table, { ...own, [column]: crossed[column] });
      await as("owner", async () => {
        // Como servidor (sem RLS) para provar que é a chave composta que barra.
        await pg.exec("reset role");
        await expect(pg.query(q.sql, q.params), column).rejects.toMatchObject({ code: "23503" });
      });
    }
  });
});

describe("assistant_messages: cada um vê só a própria conversa", () => {
  it("papéis comerciais não leem a conversa de outra pessoa; quem não tem vínculo não lê nada", async () => {
    await pg.exec("begin");
    try {
      for (const role of ["commercial_manager", "sales", "revogado", "sem_vinculo"] as const) {
        await insert("assistant_messages", { workspace_id: A.ws, user_id: users[role], role: "user", body: role });
      }
      const got: Record<string, string[]> = {};
      for (const actor of ACTORS) {
        await asActor(actor, async () => {
          got[actor] = (await pg.query<{ body: string }>("select body from assistant_messages order by body")).rows.map((r) => r.body);
        });
      }
      expect(got).toEqual({
        owner: ["oi"], commercial_manager: ["commercial_manager"], sales: ["sales"],
        media: [], production: [], finance: [], partner: [], sem_vinculo: [], revogado: [], anonimo: [],
      });
    } finally {
      await pg.exec("rollback");
    }
  });

  /** Troca de papel dentro da transação já aberta. */
  async function asActor(actor: Actor, fn: () => Promise<void>) {
    const sub = actor === "anonimo" ? "" : users[actor];
    await pg.exec(`set request.jwt.claim.sub = '${sub}'; set role ${actor === "anonimo" ? "anon" : "authenticated"};`);
    try { await fn(); }
    finally { await pg.exec("reset role; set request.jwt.claim.sub = '';"); }
  }
});

describe("RPCs", () => {
  const call = (name: keyof typeof RPCS, c: Ctx, approval: string): [string, unknown[]] => ({
    decide_approval: ["select decide_approval($1, true, 'h') as r", [approval]],
    revoke_approvals: ["select revoke_approvals($1) as r", [c.ws]],
    consume_approval: ["select consume_approval($1, $2, 'h') as r", [c.ws, approval]],
    claim_agent_task: ["select claim_agent_task($1, true) as r", [c.task]],
    reserve_ai_tokens: ["select reserve_ai_tokens($1, 'teste', 1, 1000) as r", [c.ws]],
    settle_uncertain_ad_change: ["select settle_uncertain_ad_change($1, gen_random_uuid(), 'applied', 1, 'paused') as r", [c.ws]],
    is_company_protected: ["select is_company_protected($1, $2) as r", [c.ws, c.company]],
    respond_proposal: ["select respond_proposal('x', gen_random_uuid(), 'approved', $1, null) as r", [c.ws]],
    publish_skill_version: ["select publish_skill_version($1, gen_random_uuid(), gen_random_uuid()) as r", [c.ws]],
    publish_landing_version: ["select publish_landing_version($1, $2, gen_random_uuid()) as r", [c.ws, c.landingPage]],
    unpublish_landing: ["select unpublish_landing($1, $2) as r", [c.ws, c.landingPage]],
    rename_landing: ["select rename_landing($1, $2, 'outro') as r", [c.ws, c.landingPage]],
    count_material_visit: ["select count_material_visit($1, $2, 'guia', '2027-01-01') as r", [c.ws, c.material]],
  } satisfies Record<keyof typeof RPCS, [string, unknown[]]>)[name] as [string, unknown[]];
  const approvalOf = (c: Ctx) => one("select id from approvals where workspace_id = $1", [c.ws]);
  const result = async (actor: Actor | { id: string }, q: [string, unknown[]]) => as(actor, async () => {
    try { return (await pg.query<{ r: unknown }>(...q)).rows[0].r; }
    catch (e) {
      if ((e as { code?: string }).code === "42501") return "negado";
      throw e;
    }
  });

  it("is_company_protected: membro recebe resposta, de fora recebe nulo", async () => {
    const q = call("is_company_protected", A, await approvalOf(A));
    for (const actor of ACTORS) {
      const member = (ROLES as readonly string[]).includes(actor);
      expect(await result(actor, q), actor).toEqual(actor === "anonimo" ? "negado" : member ? false : null);
    }
  });

  it.each(["decide_approval", "revoke_approvals"] as const)("%s: só o proprietário da própria operação", async (name) => {
    const [refused, ok] = name === "decide_approval" ? [false, true] : [0, 1];
    const q = call(name, A, await approvalOf(A));
    for (const actor of ACTORS) {
      expect(await result(actor, q), actor).toEqual(actor === "anonimo" ? "negado" : actor === "owner" ? ok : refused);
    }
    expect(await result({ id: ownerB }, q), "proprietário de outra operação").toEqual(refused);
  });

  it("decide_approval recusa hash diferente, pedido vencido e pedido já decidido", async () => {
    const id = await approvalOf(A);
    await as("owner", async () => {
      const decide = async (hash: string) =>
        (await pg.query<{ r: boolean }>("select decide_approval($1, true, $2) as r", [id, hash])).rows[0].r;
      expect(await decide("outro")).toBe(false);
      expect(await decide("h")).toBe(true);
      expect(await decide("h")).toBe(false);
    });
    await pg.exec("begin");
    try {
      await pg.query("update approvals set expires_at = now() - interval '1 minute' where id = $1", [id]);
      await pg.exec(`set request.jwt.claim.sub = '${users.owner}'; set role authenticated;`);
      expect((await pg.query<{ r: boolean }>("select decide_approval($1, true, 'h') as r", [id])).rows[0].r).toBe(false);
    } finally {
      await pg.exec("rollback; reset role; set request.jwt.claim.sub = '';");
    }
  });

  it("rename_landing: só quem edita páginas na própria operação", async () => {
    const q = call("rename_landing", A, await approvalOf(A));
    const renamed = (actor: Actor | { id: string }) => as(actor, async () => {
      try { await pg.query(...q); return true; } catch { return false; }
    });
    for (const actor of ACTORS) expect(await renamed(actor), actor).toBe(["owner", "commercial_manager", "media"].includes(actor));
    expect(await renamed({ id: ownerB })).toBe(false);
  });

  it.each(["consume_approval", "claim_agent_task", "reserve_ai_tokens", "respond_proposal", "count_material_visit"] as const)("%s: só o servidor", async (name) => {
    const q = call(name, A, await approvalOf(A));
    for (const actor of ACTORS) expect(await result(actor, q), actor).toBe("negado");
    expect(await result({ id: ownerB }, q)).toBe("negado");
    await pg.exec("set role service_role");
    try {
      await pg.exec("begin");
      await expect(pg.query(...q)).resolves.toBeDefined();
    } finally {
      await pg.exec("rollback; reset role;");
    }
  });
});

describe("travas de gatilho", () => {
  const rejects = (actor: Actor, sql: string, params: unknown[]) =>
    as(actor, () => expect(pg.query(sql, params)).rejects.toMatchObject({ code: "P0001" }));

  it("envio só é registrado pelo servidor", async () => {
    for (const status of ["sent", "simulated"]) {
      await rejects("owner", "update outreach_messages set status = $2 where workspace_id = $1", [A.ws, status]);
    }
  });

  it("comissão só o proprietário aprova, e material nasce rascunho", async () => {
    await rejects("sales", "update partnerships set commission_approved_by = $2 where workspace_id = $1", [A.ws, users.sales]);
    await rejects("owner", "insert into creative_assets (workspace_id, kind, source, status) values ($1,'ad_text','rules','approved')", [A.ws]);
    await rejects("sales", "update creative_assets set status = 'approved' where workspace_id = $1", [A.ws]);
  });
});

describe("permissões fechadas pela 0020", () => {
  /** Prepara como servidor, age como o ator e devolve o que o servidor vê depois. Tudo é desfeito. */
  async function scenario<T>(actor: Role, prepare: string[], action: [string, unknown[]], check: string): Promise<T> {
    await pg.exec("begin");
    try {
      for (const sql of prepare) await pg.query(sql);
      await pg.exec(`set request.jwt.claim.sub = '${users[actor]}'; set role authenticated; savepoint acao;`);
      // Depois da correção o banco pode recusar com erro: isso também conta como barrado.
      try { await pg.query(...action); }
      catch (e) {
        if (!["42501", "P0001", "23503", "23514"].includes((e as { code?: string }).code ?? "")) throw e;
        await pg.exec("rollback to savepoint acao");
      }
      await pg.exec("reset role; set request.jwt.claim.sub = '';");
      return (await pg.query<{ v: T }>(check)).rows[0].v;
    } finally {
      await pg.exec("rollback; reset role; set request.jwt.claim.sub = '';");
    }
  }
  const messagesLeft = () => `select count(*)::int as v from outreach_messages where workspace_id = '${A.ws}'`;
  const sent = () => [`update outreach_messages set status = 'sent', occurred_at = now() where workspace_id = '${A.ws}'`];

  // Excluir contato ou oportunidade apagaria o mesmo histórico, mas a 0006 já tirou essa exclusão: protegido.
  it("vendas não exclui o contato que carrega o histórico", async () => {
    expect(await scenario("sales", sent(), ["delete from contacts where id = $1", [A.contact]], messagesLeft())).toBe(1);
  });

  it("gestão não apaga o histórico de mensagens ao excluir a cadência (cascata)", async () => {
    expect(await scenario("commercial_manager", sent(), ["delete from cadences where id = $1", [A.cadence]], messagesLeft())).toBe(1);
  });

  it("mensagem já enviada não é reescrita pela API", async () => {
    expect(await scenario("sales", sent(),
      ["update outreach_messages set body = 'reescrito', status = 'draft' where workspace_id = $1", [A.ws]],
      `select body || '/' || status as v from outreach_messages where workspace_id = '${A.ws}'`)).toBe("corpo/sent");
  });

  it("mídia não apaga a autorização do proprietário ao excluir a campanha (cascata)", async () => {
    expect(await scenario("media", [], ["delete from campaigns where id = $1", [A.campaign]],
      `select count(*)::int as v from ad_authorizations where workspace_id = '${A.ws}'`)).toBe(1);
  });

  it("só o proprietário declara um canal homologado (hoje só a tela confere)", async () => {
    expect(await scenario("media", [],
      ["update channel_configs set status = 'homologated' where workspace_id = $1", [A.ws]],
      `select status as v from channel_configs where workspace_id = '${A.ws}'`)).toBe("not_connected");
  });

  it("experimento iniciado não volta a rascunho para ter as variantes trocadas", async () => {
    await pg.exec("begin");
    let variants: unknown;
    try {
      await pg.query("update experiments set status = 'running' where workspace_id = $1", [A.ws]);
      await pg.exec(`set request.jwt.claim.sub = '${users.commercial_manager}'; set role authenticated; savepoint acao;`);
      try {
        await pg.query("update experiments set status = 'draft' where workspace_id = $1", [A.ws]);
        await pg.query(`update experiments set variants = '["x","y"]' where workspace_id = $1`, [A.ws]);
      } catch (e) {
        if ((e as { code?: string }).code !== "P0001") throw e;
        await pg.exec("rollback to savepoint acao");
      }
      variants = (await pg.query<{ v: unknown }>("select variants as v from experiments where workspace_id = $1", [A.ws])).rows[0].v;
    } finally {
      await pg.exec("rollback; reset role; set request.jwt.claim.sub = '';");
    }
    expect(variants).toEqual(["a", "b"]);
  });

  it("variante já atribuída a uma oportunidade não é trocada", async () => {
    expect(await scenario("sales", [],
      ["update experiment_assignments set variant = 'b' where workspace_id = $1", [A.ws]],
      `select variant as v from experiment_assignments where workspace_id = '${A.ws}'`)).toBe("a");
  });

  const approved = () => [`update creative_assets set status = 'approved' where workspace_id = '${A.ws}'`];
  const creative = () => `select coalesce(max(status), 'apagado') as v from creative_assets where workspace_id = '${A.ws}'`;

  it("vendas não recusa nem desfaz material aprovado (a tela exige aprovador)", async () => {
    expect(await scenario("sales", approved(),
      ["update creative_assets set status = 'rejected' where workspace_id = $1", [A.ws]], creative())).toBe("approved");
  });

  it("vendas não apaga material aprovado", async () => {
    expect(await scenario("sales", approved(),
      ["delete from creative_assets where workspace_id = $1", [A.ws]], creative())).toBe("approved");
  });

  it("evidência de contato é proveniência: vendas não reescreve", async () => {
    expect(await scenario("sales", [],
      ["update contact_evidence set value = 'outro@b.invalid', method = 'inventado' where workspace_id = $1", [A.ws]],
      `select value as v from contact_evidence where workspace_id = '${A.ws}'`)).toBe("a@b.invalid");
  });

  // Autoria informada pela API (o mesmo princípio da migração 0019).
  it("quem registrou o descadastro é quem está logado", async () => {
    expect(await scenario("sales", [],
      ["insert into suppressions (workspace_id, channel, value, reason, created_by) values ($1,'email','z@b.invalid','x',$2)", [A.ws, users.owner]],
      "select created_by as v from suppressions where value = 'z@b.invalid'")).toBe(users.sales);
  });

  it("o autor da mensagem é quem está logado", async () => {
    expect(await scenario("sales", [],
      ["insert into outreach_messages (workspace_id, opportunity_id, channel, body, actor_id) values ($1,$2,'email','forjada',$3)", [A.ws, A.opportunity, users.owner]],
      "select actor_id as v from outreach_messages where body = 'forjada'")).toBe(users.sales);
  });

  it("responsável pela parceria é alguém da própria operação", async () => {
    expect(await scenario("sales", [],
      ["update partnerships set owner_id = $2 where workspace_id = $1", [A.ws, ownerB]],
      `select owner_id as v from partnerships where workspace_id = '${A.ws}'`)).toBeNull();
  });

  it("quem deixou de ser comercial não relê a conversa antiga com o assistente", async () => {
    await pg.exec("begin");
    try {
      await insert("assistant_messages", { workspace_id: A.ws, user_id: users.production, role: "assistant", body: "margem" });
      await pg.exec(`set request.jwt.claim.sub = '${users.production}'; set role authenticated;`);
      expect((await pg.query("select 1 from assistant_messages")).rows).toEqual([]);
    } finally {
      await pg.exec("rollback; reset role; set request.jwt.claim.sub = '';");
    }
  });
});

describe("0020 não barra o uso normal das telas", () => {
  it("rascunho vira feito, aprovado é exportado e mídia salva canal já homologado", async () => {
    await pg.exec("begin");
    try {
      await pg.query("update creative_assets set status = 'approved' where workspace_id = $1", [A.ws]);
      await pg.query("update channel_configs set status = 'homologated' where workspace_id = $1", [A.ws]);
      const { channel } = (await pg.query<{ channel: string }>("select channel from channel_configs where workspace_id = $1", [A.ws])).rows[0];
      await pg.exec(`set request.jwt.claim.sub = '${users.sales}'; set role authenticated;`);
      for (const sql of [
        "update outreach_messages set status = 'done_manual', occurred_at = now() where workspace_id = $1 returning 1",
        "update outreach_messages set status = 'replied' where workspace_id = $1 returning 1",
        "update creative_assets set status = 'exported' where workspace_id = $1 returning 1",
      ]) expect((await pg.query(sql, [A.ws])).rows, sql).toHaveLength(1);
      await pg.exec(`set request.jwt.claim.sub = '${users.media}';`);
      await expect(pg.query(
        `insert into channel_configs (workspace_id, channel, status) values ($1,$2,'homologated')
         on conflict (workspace_id, channel) do update set notes = 'x'`, [A.ws, channel])).resolves.toBeDefined();
    } finally {
      await pg.exec("rollback; reset role; set request.jwt.claim.sub = '';");
    }
  });
});
