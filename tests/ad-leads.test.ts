import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { encrypt } from "@/lib/crypto";
import { ingestMetaLeads, recordLead } from "@/modules/ads/lead-intake";
import { googleLeadKey, leadPerson, parseGoogleLead, parseJson, parseMetaLead, parseMetaWebhook } from "@/modules/ads/leads";
import { fakeDb } from "./whatsapp-fake-db";

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/supabase/admin", () => ({ adminClient: () => state.db }));

const WS = "ws1", CONN = "11111111-1111-1111-1111-111111111111";
type Db = ReturnType<typeof fakeDb>;
let db: Db;
let protectedCompany = false;

/** O dublê do WhatsApp não devolve a linha inserida nem filtra por ilike/JSON: completa só isso. */
function leadDb(seed: Record<string, Record<string, unknown>[]> = {}) {
  const base = fakeDb({ funnel_stages: [WS, "ws2"].map((w) => ({ id: `s-${w}`, workspace_id: w, kind: "open", position: 1 })), ...seed },
    { webhook_events: [["provider", "dedupe_key"]], contacts: [["workspace_id", "phone"]], opportunities: [["workspace_id", "dedupe_key"]] });
  const from = base.from;
  base.from = (name: string) => {
    const q = from(name);
    const insert = q.insert;
    q.insert = (v) => {
      insert(v);
      const select = () => ({ single: async () => {
        const r = await q;
        return { error: r.error, data: r.error ? null : base.tables[name].at(-1) };
      } });
      return Object.assign(Object.create(q), { select, then: q.then });
    };
    return Object.assign(q, {
      ilike: (c: string, p: string) => q.in(c, (base.tables[name] ?? []).map((r) => r[c])
        .filter((v) => String(v ?? "").toLowerCase() === p.replace(/\\/g, "").toLowerCase())),
      eq: ((eq) => (c: string, v: unknown) => c.startsWith("config->>")
        ? q.in("id", (base.tables[name] ?? []).filter((r) => (r.config as Record<string, string>)[c.slice(9)] === v).map((r) => r.id))
        : eq(c, v))(q.eq),
    });
  };
  base.rpc = async () => ({ data: protectedCompany, error: null });
  return base;
}
const client = () => db as never;

beforeEach(() => {
  vi.stubEnv("APP_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
  vi.stubEnv("META_APP_SECRET", "app-secret");
  vi.stubEnv("META_LEADS_VERIFY_TOKEN", "verify");
  protectedCompany = false;
  db = leadDb();
  state.db = db;
});

const googleBody = (extra: Record<string, unknown> = {}) => ({
  lead_id: "L1", form_id: 5, gcl_id: "g1", google_key: googleLeadKey(CONN, undefined),
  user_column_data: [
    { column_id: "FULL_NAME", string_value: "Ana" }, { column_id: "COMPANY_NAME", string_value: "Acme" },
    { column_id: "PHONE_NUMBER", string_value: "+5511999998888" }, { column_id: "EMAIL", string_value: "Ana@Acme.com" },
  ], ...extra,
});

describe("Google", () => {
  const post = async (body: unknown, status = "pending") => {
    db = leadDb({ connections: [{ id: CONN, workspace_id: WS, provider: "google_ads", status, config: {} }] });
    state.db = db;
    const { POST } = await import("@/app/api/webhooks/google-leads/[connection]/route");
    return POST(new Request("http://x", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ connection: CONN }) });
  };

  it("aceita a chave certa e cria empresa, contato e oportunidade sem consentimento", async () => {
    const res = await post(googleBody());
    expect([res.status, await res.json()]).toEqual([200, {}]);
    expect(db.tables.companies[0].name).toBe("Acme");
    expect(db.tables.contacts[0]).toMatchObject({ phone: "5511999998888", email: "ana@acme.com" });
    expect(db.tables.contacts[0].whatsapp_permission).toBeUndefined();
    expect(db.tables.opportunities[0]).toMatchObject({ signal: "confirmed_interest", first_origin: { channel: "google_ads", gclid: "g1" } });
    expect(JSON.stringify(db.tables.webhook_events)).not.toMatch(/Ana|google_key/);
  });
  it("recusa chave errada e conexão desativada sem gravar nada", async () => {
    expect((await post(googleBody({ google_key: "errada" }))).status).toBe(401);
    expect(db.tables.webhook_events).toBeUndefined();
    expect((await post(googleBody(), "disabled")).status).toBe(404);
  });
  it("lead de teste responde 200 sem entrar no CRM", async () => {
    expect((await post(googleBody({ is_test: true }))).status).toBe(200);
    expect(db.tables.opportunities).toBeUndefined();
    expect(db.tables.contacts).toBeUndefined();
  });
  it("chave muda com a versão e com a conexão", () => {
    expect(googleLeadKey(CONN, "2")).not.toBe(googleLeadKey(CONN, undefined));
    expect(googleLeadKey("outra", undefined)).not.toBe(googleLeadKey(CONN, undefined));
  });
});

describe("gravação", () => {
  const lead = () => parseGoogleLead(googleBody())!;

  it("reentrega não duplica", async () => {
    expect(await recordLead(client(), WS, lead())).toBe("saved");
    expect(await recordLead(client(), WS, lead())).toBe("duplicate");
    expect([db.tables.opportunities.length, db.tables.contacts.length, db.tables.activities.length]).toEqual([1, 1, 1]);
  });
  it("retomada após falha parcial completa sem duplicar", async () => {
    await recordLead(client(), WS, lead());
    delete db.tables.webhook_events[0].processed_at;
    db.tables.activities = [];
    expect(await recordLead(client(), WS, lead())).toBe("saved");
    expect([db.tables.opportunities.length, db.tables.companies.length, db.tables.activities.length]).toEqual([1, 1, 1]);
  });
  it("reaproveita contato descadastrado mesmo sem o nono dígito e não mexe na permissão", async () => {
    db = leadDb({ contacts: [{ id: "c1", workspace_id: WS, phone: "551199998888", whatsapp_permission: "opted_out" }] });
    await recordLead(client(), WS, lead());
    expect(db.tables.contacts).toEqual([expect.objectContaining({ id: "c1", whatsapp_permission: "opted_out" })]);
    expect(db.tables.opportunities[0].next_action).toMatch(/descadastrado/);
  });
  it("lead sem empresa usa a do contato, e a proteção vale", async () => {
    db = leadDb({ contacts: [{ id: "c1", workspace_id: WS, phone: "5511999998888", company_id: "co1", whatsapp_permission: "unknown" }] });
    protectedCompany = true;
    await recordLead(client(), WS, parseGoogleLead(googleBody({ user_column_data: [{ column_id: "PHONE_NUMBER", string_value: "+5511999998888" }] }))!);
    expect(db.tables.opportunities[0]).toMatchObject({ company_id: "co1", needs_triage: true });
  });
  it("entende nomes de campo em português", () => {
    const field = (name: string, v: string) => ({ name, values: [v] });
    const lead = parseMetaLead({ id: "1", field_data: [field("nome_completo", "Caio"), field("Número de telefone", "(11) 98888-7777"),
      field("e-mail", "C@x.com"), field("nome_da_empresa", "Beta")] })!;
    expect(leadPerson(lead)).toMatchObject({ name: "Caio", phone: "5511988887777", email: "c@x.com", company: "Beta" });
  });
  it("conta protegida entra para triagem", async () => {
    protectedCompany = true;
    await recordLead(client(), WS, lead());
    expect(db.tables.opportunities[0].needs_triage).toBe(true);
  });
});

describe("Meta", () => {
  const PAGE = "1234567890123456789", LEAD = "9876543210987654321";
  const conn = (id: string, ws: string) => ({ id, workspace_id: ws, provider: "instagram_ads", status: "connected", config: { pageId: PAGE } });
  const secrets = (ids: string[], expires?: string) => ids.map((id) =>
    ({ connection_id: id, ciphertext: encrypt(JSON.stringify({ access_token: `user-${id}`, expires_at: expires })) }));
  const graph = (allowed: string[], status = 403) => (async (url: string, init: RequestInit) => {
    const auth = (init.headers as Record<string, string>).authorization;
    if (!allowed.some((id) => auth.endsWith(id))) return Response.json({ error: { message: "negado" } }, { status });
    return Response.json(url.includes(`/${LEAD}?`)
      ? { id: LEAD, form_id: "1", field_data: [{ name: "full_name", values: ["Bia"] }, { name: "email", values: ["bia@x.com"] }] }
      : { access_token: auth.replace("Bearer user", "page") });
  }) as typeof fetch;
  const change = { leadgenId: LEAD, pageId: PAGE };
  const two = (expires?: string) => {
    db = leadDb({ connections: [conn("a", WS), conn("b", "ws2")], connection_secrets: secrets(["a", "b"], expires) });
    state.db = db;
  };

  it("não perde precisão dos IDs grandes", () => {
    const raw = `{"object":"page","entry":[{"id":"1","changes":[{"field":"leadgen","value":{"leadgen_id":${LEAD},"page_id":${PAGE}}}]}]}`;
    expect(parseMetaWebhook(parseJson(raw))).toEqual([change]);
  });
  it("lead da Meta leva conta, anúncio e campanha reconhecida pelas métricas", async () => {
    db = leadDb({ connections: [conn("a", WS)], connection_secrets: secrets(["a"]),
      ad_metrics: [{ workspace_id: WS, channel: "instagram", creative_key: "55", campaign_external_id: "900" }] });
    const f = (async (url: string) => Response.json(url.includes(`/${LEAD}?`)
      ? { id: LEAD, form_id: "1", ad_id: "55", field_data: [{ name: "full_name", values: ["Bia"] }] }
      : { access_token: "page" })) as typeof fetch;
    expect(await ingestMetaLeads(client(), [change], f)).toBe(true);
    expect(db.tables.opportunities[0].first_origin).toMatchObject({ channel: "meta_ads", connection_id: "a", ad_id: "55", campaign_id: "900", form_id: "1" });
    expect(db.tables.touchpoints).toHaveLength(1);
  });
  it("mesma Página em dois workspaces: só entra onde o token lê o lead", async () => {
    two();
    expect(await ingestMetaLeads(client(), [change], graph(["a"]))).toBe(true);
    expect(db.tables.opportunities.map((o) => o.workspace_id)).toEqual([WS]);
    expect(db.tables.connections[1].last_error).toMatch(/não importado/);
  });
  it("pede reentrega em falha temporária ou token expirado; ignora Página desconhecida", async () => {
    two();
    expect(await ingestMetaLeads(client(), [change], graph(["a"], 500))).toBe(false);
    two("2000-01-01T00:00:00Z");
    expect(await ingestMetaLeads(client(), [change], graph(["a", "b"]))).toBe(false);
    expect(db.tables.opportunities).toBeUndefined();
    expect(await ingestMetaLeads(client(), [{ ...change, pageId: "1" }], graph([]))).toBe(true);
  });
  it("reconhece o lead da ferramenta de teste", () => {
    expect(parseMetaLead({ id: "1", field_data: [{ name: "full_name", values: ["<test lead: dummy data for full_name>"] }] })?.test).toBe(true);
  });
  it("rota confere verify token e assinatura", async () => {
    const { GET, POST } = await import("@/app/api/webhooks/meta-leads/route");
    const q = (t: string) => new Request(`http://x?hub.mode=subscribe&hub.verify_token=${t}&hub.challenge=42`);
    expect(await (await GET(q("verify"))).text()).toBe("42");
    expect((await GET(q("x"))).status).toBe(403);
    const body = JSON.stringify({ object: "page", entry: [] });
    const send = (sig: string) => POST(new Request("http://x", { method: "POST", body, headers: { "x-hub-signature-256": sig } }));
    expect((await send("sha256=" + "0".repeat(64))).status).toBe(401);
    expect((await send("sha256=" + createHmac("sha256", "app-secret").update(body).digest("hex"))).status).toBe(200);
  });
});
