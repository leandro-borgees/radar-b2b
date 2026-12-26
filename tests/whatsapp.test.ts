import { createHmac } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { evaluate, isOptOut, type EligibilityInput } from "@/modules/whatsapp/eligibility";
import { ingest } from "@/modules/whatsapp/inbound";
import { sequenceStep } from "@/modules/whatsapp/jobs";
import { SIMULATED, dispatch, queueMessage } from "@/modules/whatsapp/send";
import { startSequence } from "@/modules/whatsapp/sequences";
import { nextStatus, parseWebhook, verifySignature } from "@/modules/whatsapp/webhook";
import { fakeDb } from "./whatsapp-fake-db";

const ref = "0123456789abcdef0123456789abcdef";
const payload = (text: string, extra: object = {}, id = "wamid.1", phoneNumberId = "111") => ({
  object: "whatsapp_business_account",
  entry: [{ id: "waba", changes: [{ field: "messages", value: {
    messaging_product: "whatsapp", metadata: { phone_number_id: phoneNumberId },
    contacts: [{ wa_id: "551188887777", profile: { name: "Maria Souza" } }],
    messages: [{ from: "551188887777", id, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: text }, ...extra }],
  } }] }],
});

const seed = () => fakeDb({
  connections: [{ id: "c1", workspace_id: "w1", provider: "whatsapp", external_account_id: "111", status: "connected", config: {} }],
  workspaces: [{ id: "w1", timezone: "America/Sao_Paulo", commercial_rules: {} }],
  contacts: [{ id: "p1", workspace_id: "w1", name: "Maria", phone: "5511988887777", whatsapp_permission: "transactional", permission_at: null, company_id: null }],
  funnel_stages: [{ id: "s1", workspace_id: "w1", name: "Oportunidade", kind: "open" }],
  opportunities: [{ id: "o1", workspace_id: "w1", contact_id: "p1", stage_id: "s1", created_at: "2026-01-01" }],
  quote_requests: [
    { id: "q1", workspace_id: "w1", public_ref: ref, opportunity_id: "o1", conversation_at: null },
    { id: "q2", workspace_id: "w2", public_ref: "f".repeat(32), opportunity_id: "outra", conversation_at: null },
  ],
}, {
  webhook_events: [["provider", "dedupe_key"]], messages: [["workspace_id", "provider_message_id"], ["workspace_id", "idempotency_key"]],
  conversations: [["workspace_id", "phone"]], sequences: [["workspace_id", "dedupe_key"]], jobs: [["dedupe_key"]],
});
const admin = (db: ReturnType<typeof seed>) => db as unknown as SupabaseClient;

afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("assinatura", () => {
  const body = Buffer.from('{"a":"ç"}');
  const good = "sha256=" + createHmac("sha256", "segredo").update(body).digest("hex");
  it("aceita só o HMAC do corpo bruto", () => {
    expect(verifySignature(body, good, "segredo")).toBe(true);
    expect(verifySignature(Buffer.from('{"a":"c"}'), good, "segredo")).toBe(false);
    expect(verifySignature(body, good, "outro")).toBe(false);
    expect(verifySignature(body, null, "segredo")).toBe(false);
    expect(verifySignature(body, "sha256=abc", "segredo")).toBe(false);
    expect(verifySignature(body, good, "")).toBe(false);
  });
});

describe("leitura do webhook", () => {
  it("guarda o referral com ctwa_clid", () => {
    const [m] = parseWebhook(payload("oi", { referral: { source_type: "ad", source_id: "9", ctwa_clid: "abc", inventado: "x" } }));
    expect(m).toMatchObject({ type: "message", name: "Maria Souza", referral: { source_type: "ad", source_id: "9", ctwa_clid: "abc" } });
    expect(JSON.stringify(m)).not.toContain("inventado");
  });
  it("ignora lixo", () => expect(parseWebhook({ object: "page" })).toEqual([]));
  it("não regride status nem marca lido sem sinal", () => {
    expect(nextStatus("accepted", "delivered")).toBe("delivered");
    expect(nextStatus("read", "delivered")).toBeNull();
    expect(nextStatus("delivered", "failed")).toBeNull();
    expect(nextStatus("sent", "outro")).toBeNull();
  });
});

describe("elegibilidade", () => {
  const now = new Date("2026-12-21T15:00:00Z"); // 12h em São Paulo
  const approved = { kind: "provider_template" as const, category: "utility", internalApproved: true, providerStatus: "APPROVED" };
  const base: EligibilityInput = {
    now, timeZone: "America/Sao_Paulo", permission: "transactional", permissionAt: null, lastInboundAt: "2026-12-21T14:00:00Z",
    template: null, automated: false, marketing: false, protectedAccount: false, negotiating: false, needsHuman: false,
    fromHour: 9, toHour: 18, lastAutomatedAt: null, contactAutomated7d: 0, workspaceSent24h: 0, dailyLimit: 250,
  };
  const check = (p: Partial<EligibilityInput>) => evaluate({ ...base, ...p });
  const auto = { automated: true, template: approved };
  it("janela e modelo", () => {
    expect(check({})).toBeNull();
    expect(check({ lastInboundAt: "2026-12-19T14:00:00Z" })?.reason).toMatch(/24h/);
    expect(check({ lastInboundAt: null, template: approved })).toBeNull();
    expect(check({ lastInboundAt: null, template: { ...approved, providerStatus: "PAUSED" } })?.reason).toMatch(/Meta/);
    expect(check({ lastInboundAt: null, template: approved, permission: "unknown" })?.reason).toMatch(/permissão/);
  });
  it("marketing, carteira, negociação e descadastro", () => {
    expect(check({ ...auto, marketing: true })?.reason).toMatch(/marketing/);
    expect(check({ ...auto, marketing: true, permission: "marketing", protectedAccount: true })?.reason).toMatch(/protegida/);
    expect(check({ ...auto, marketing: true, permission: "marketing", negotiating: true })?.reason).toMatch(/negociação/);
    expect(check({ permission: "opted_out", permissionAt: "2026-12-21T14:30:00Z" })?.reason).toMatch(/não receber/);
    expect(check({ permission: "opted_out", permissionAt: "2026-12-21T13:00:00Z" })).toBeNull();
  });
  it("horário, cadência e limite são temporários", () => {
    expect(check({ ...auto, fromHour: 13 })).toMatchObject({ temporary: true });
    expect(check({ ...auto, lastAutomatedAt: "2026-12-21T10:00:00Z" })).toMatchObject({ temporary: true });
    expect(check({ ...auto, contactAutomated7d: 3 })).toMatchObject({ temporary: true });
    expect(check({ workspaceSent24h: 250 })).toMatchObject({ temporary: true });
  });
  it("SAIR e PARAR só como mensagem inteira", () => {
    expect(isOptOut(" Sair. ")).toBe(true);
    expect(isOptOut("PARAR")).toBe(true);
    expect(isOptOut("vou sair às 18h")).toBe(false);
  });
});

describe("recebimento", () => {
  it("reentrega não duplica; associa contato e pedido do mesmo workspace", async () => {
    const db = seed();
    const items = parseWebhook(payload(`Olá, pedido ${ref}`));
    await ingest(admin(db), items);
    await ingest(admin(db), items);
    expect(db.tables.messages).toHaveLength(1);
    expect(db.tables.contacts).toHaveLength(1); // reconhece o número sem o nono dígito
    expect(db.tables.conversations[0]).toMatchObject({ workspace_id: "w1", contact_id: "p1", opportunity_id: "o1" });
    expect(db.tables.quote_requests[0].conversation_at).toBeTruthy();
  });
  it("não usa referência de outro workspace nem número desconhecido", async () => {
    const db = seed();
    await ingest(admin(db), parseWebhook(payload("f".repeat(32))));
    await ingest(admin(db), parseWebhook(payload("oi", {}, "wamid.2", "999")));
    expect(db.tables.quote_requests[1].conversation_at).toBeNull();
    expect(db.tables.conversations[0].opportunity_id).toBe("o1");
    expect(db.tables.messages).toHaveLength(1);
  });
  it("PARAR descadastra e encerra sequências", async () => {
    const db = seed();
    db.tables.sequences = [{ id: "seq", workspace_id: "w1", contact_id: "p1", status: "active" }];
    await ingest(admin(db), parseWebhook(payload("PARAR")));
    expect(db.tables.contacts[0].whatsapp_permission).toBe("opted_out");
    expect(db.tables.sequences[0].status).toBe("stopped");
  });
});

describe("envio", () => {
  const prepare = async (db: ReturnType<typeof seed>) => {
    await ingest(admin(db), parseWebhook(payload("oi")));
    return queueMessage(admin(db), "w1", { conversationId: db.tables.conversations[0].id as string, body: "olá", idempotencyKey: "k1" });
  };
  const live = () => {
    vi.stubEnv("ALLOW_LIVE_SEND", "true");
    vi.stubEnv("APP_ENCRYPTION_KEY", Buffer.alloc(32, 1).toString("base64"));
  };
  const connect = async (db: ReturnType<typeof seed>) => {
    const { encrypt } = await import("@/lib/crypto");
    db.tables.connection_secrets = [{ connection_id: "c1", ciphertext: encrypt("token-de-teste") }];
  };

  it("simula por padrão, sem chamar a rede", async () => {
    vi.stubEnv("ALLOW_LIVE_SEND", "false");
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const db = seed();
    const sent = await dispatch(admin(db), "w1", (await prepare(db)).id);
    expect(sent).toMatchObject({ status: "recorded", status_detail: SIMULATED });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("repetir o mesmo envio chama a API uma única vez", async () => {
    live();
    const fetch = vi.fn(async () => Response.json({ messages: [{ id: "wamid.out" }] }));
    vi.stubGlobal("fetch", fetch);
    const db = seed();
    await connect(db);
    const queued = await prepare(db);
    await Promise.all([dispatch(admin(db), "w1", queued.id), dispatch(admin(db), "w1", queued.id)]);
    await dispatch(admin(db), "w1", queued.id);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(db.tables.messages.find((m) => m.id === queued.id)).toMatchObject({ status: "accepted", provider_message_id: "wamid.out" });
  });
  it("recusa permite nova tentativa; falta de resposta não reenvia", async () => {
    live();
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ error: { message: "x" } }, { status: 400 }))
      .mockRejectedValueOnce(new Error("rede"));
    vi.stubGlobal("fetch", fetch);
    const db = seed();
    await connect(db);
    const queued = await prepare(db);
    expect((await dispatch(admin(db), "w1", queued.id)).status).toBe("failed");
    expect((await dispatch(admin(db), "w1", queued.id)).status).toBe("queued");
    await dispatch(admin(db), "w1", queued.id);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("teto diário vale pela hora da saída, mesmo para mensagens criadas há dias", async () => {
    live();
    const fetch = vi.fn(async () => Response.json({ messages: [{ id: "wamid.q" }] }));
    vi.stubGlobal("fetch", fetch);
    const db = seed();
    await connect(db);
    db.tables.workspaces[0].commercial_rules = { whatsapp_daily_limit: 1 };
    const first = await prepare(db);
    const second = await queueMessage(admin(db), "w1", { conversationId: first.conversation_id, body: "oi 2", idempotencyKey: "k2" });
    for (const m of db.tables.messages.filter((x) => x.direction === "out")) m.created_at = "2020-01-01T00:00:00.000Z";
    const sent = await Promise.all([first.id, second.id].map((id) => dispatch(admin(db), "w1", id)));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(sent.map((m) => m.status).sort()).toEqual(["accepted", "blocked"]);
  });
  it("sequência é única e o passo repetido não duplica mensagem", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-21T15:00:00Z") });
    const db = seed();
    db.tables.message_templates = [{ id: "t1", workspace_id: "w1", name: "ack", kind: "provider_template", category: "utility", language: "pt_BR", body: "Oi {{1}}", internal_approved_at: "x", provider_status: "APPROVED" }];
    db.tables.automations = [{ id: "a1", workspace_id: "w1", kind: "briefing_ack", template_id: "t1", delay_hours: 0, max_steps: 2, send_from_hour: 9, send_to_hour: 18, enabled: true }];
    const input = { contactId: "p1", automationKind: "briefing_ack" as const, dedupeKey: "d1" };
    expect((await startSequence(admin(db), "w1", input)).started).toBe(true);
    expect((await startSequence(admin(db), "w1", input)).started).toBe(false);
    expect(db.tables.jobs).toHaveLength(1);
    const job = { id: "j", workspace_id: "w1", kind: "whatsapp_sequence_step", payload: db.tables.jobs[0].payload as Record<string, unknown>, attempts: 1, max_attempts: 5 };
    await sequenceStep(job, admin(db));
    await sequenceStep(job, admin(db));
    expect(db.tables.messages).toHaveLength(1);
    expect(db.tables.messages[0]).toMatchObject({ body: "Oi Maria", status: "recorded" });
    expect(db.tables.sequences[0]).toMatchObject({ step: 1, status: "active" });
  });
});
