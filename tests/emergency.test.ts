import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setEmergency } from "@/app/(app)/configuracoes/saude/actions";
import { tick } from "@/worker/tick";
import type { Job } from "@/lib/jobs";
import { sendDraft } from "@/modules/cadence/send";
import type { EmailProvider } from "@/modules/cadence/provider";
import { anthropicWebSearch, type SearchDeps } from "@/modules/intel/web-search";
import { assertNotStopped, emergencyReason, emergencyState, EmergencyHold, guardedFetch, parkJob } from "@/modules/maintenance/emergency";
import { holdIfPaused, JOB_CHANNEL, jobChannel } from "@/modules/maintenance/pause";
import { applyEmergency, heldCount } from "@/modules/maintenance/resume";
import { jobs as ads } from "@/modules/ads/jobs";
import { jobs as contacts } from "@/modules/contacts/jobs";
import { jobs as maintenance } from "@/modules/maintenance/jobs";
import { jobs as cadence } from "@/modules/cadence/jobs";
import { jobs as intel } from "@/modules/intel/jobs";
import { jobs as radar } from "@/modules/radar/jobs";
import { jobs as scoring } from "@/modules/scoring/jobs";
import { jobs as pncp } from "@/modules/signals/pncp-jobs";
import { jobs as whatsapp } from "@/modules/whatsapp/jobs";
import { dispatch, queueMessage } from "@/modules/whatsapp/send";
import { asUser, freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const server = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/supabase/admin", () => ({ adminClient: () => new Proxy({}, { get: (_, k) => (server.db as Record<string | symbol, unknown>)[k] }) }));

const ctx = vi.hoisted(() => ({ role: "owner" as string }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`REDIRECT ${url}`); }, notFound: () => { throw new Error("NOT_FOUND"); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth", () => ({
  requireContext: async (roles?: string[]) => {
    if (roles && !roles.includes(ctx.role)) { const { notFound } = await import("next/navigation"); notFound(); }
    return { supabase: context.db, workspace: context.workspace, user: { id: context.user }, role: ctx.role };
  },
}));
const context = { db: null as unknown, workspace: { id: "", timezone: "America/Sao_Paulo" }, user: "" };

vi.mock("server-only", () => ({}));
let pg: PGlite, db: SupabaseClient, ws: string, user: string;
const q = async <T = Record<string, string>>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;
const stop = (...channels: string[]) => pg.query(
  "insert into emergency_stops (workspace_id, channels) values ($1,$2) on conflict (workspace_id) do update set channels = excluded.channels", [ws, channels]);
const job = async (kind: string, payload: object = {}) => (await q<Job>(
  "insert into jobs (workspace_id, kind, payload, status, attempts) values ($1,$2,$3,'running',1) returning *", [ws, kind, JSON.stringify(payload)]))[0];
const jobRow = async (id: string) => (await q<{ status: string; attempts: number; held_at: string | null; run_at: Date }>(
  "select status, attempts, held_at, run_at from jobs where id=$1", [id]))[0];

beforeEach(async () => {
  pg = await freshDb();
  ({ ws, user } = await seedWorkspace(pg, "alpha"));
  db = pgClient(pg);
  server.db = db;
  context.db = db; context.workspace.id = ws; context.user = user;
  ctx.role = "owner";
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

/** Conversa de WhatsApp pronta para envio real, com o provedor substituído por um espião. */
async function whatsappSetup() {
  vi.stubEnv("ALLOW_LIVE_SEND", "true");
  vi.stubEnv("APP_ENCRYPTION_KEY", Buffer.alloc(32, 1).toString("base64"));
  const { encrypt } = await import("@/lib/crypto");
  const contact = (await q<{ id: string }>("insert into contacts (workspace_id, name, phone, source) values ($1,'Ana','5511999990000','teste') returning id", [ws]))[0].id;
  const conn = (await q<{ id: string }>(
    "insert into connections (workspace_id, provider, external_account_id, display_name, status) values ($1,'whatsapp','123','n','connected') returning id", [ws]))[0].id;
  await pg.query("insert into connection_secrets (connection_id, ciphertext) values ($1,$2)", [conn, encrypt("token-teste")]);
  const conversation = (await q<{ id: string }>(
    "insert into conversations (workspace_id, phone, contact_id, last_inbound_at) values ($1,'5511999990000',$2,now()) returning id", [ws, contact]))[0].id;
  // Entrada recente: abre a janela de 24 h para texto livre.
  await pg.query("insert into messages (workspace_id, conversation_id, direction, body, status) values ($1,$2,'in','oi','received')", [ws, conversation]);
  const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ messages: [{ id: "wamid.1" }] })));
  vi.stubGlobal("fetch", fetchSpy);
  const message = await queueMessage(db, ws, { conversationId: conversation, body: "olá", idempotencyKey: "manual:1" });
  return { fetchSpy, message, conversation, contact };
}

describe("estado e classificação", () => {
  it("todo tipo de job registrado está classificado; desconhecido é retido", () => {
    const kinds = [ads, contacts, maintenance, cadence, intel, radar, scoring, pncp, whatsapp]
      .flatMap((m) => Object.keys(m.handlers)).concat("agent.run");
    expect(kinds.filter((k) => !(k in JOB_CHANNEL))).toEqual([]);
    expect(jobChannel({ kind: "novo.tipo", payload: {} })).toBe("all");
  });

  it("bloqueia só o canal escolhido; 'all' bloqueia tudo", async () => {
    expect(await emergencyReason(db, ws, "email")).toBeNull();
    await stop("whatsapp");
    expect(await emergencyReason(db, ws, "whatsapp")).toContain("emergência");
    expect(await emergencyReason(db, ws, "email")).toBeNull();
    await stop("all");
    expect(await emergencyReason(db, ws, "ads")).toContain("emergência");
  });

  it("sem a migração o app segue; só o proprietário grava", async () => {
    const manager = crypto.randomUUID();
    await pg.query("insert into auth.users (id, email) values ($1,'g@teste.invalid')", [manager]);
    await pg.query("insert into memberships (workspace_id, user_id, role) values ($1,$2,'commercial_manager')", [ws, manager]);
    const insert = () => pg.query("insert into emergency_stops (workspace_id, channels) values ($1,'{all}')", [ws]);
    await expect(asUser(pg, manager, insert)).rejects.toThrow();
    await asUser(pg, user, insert);
    await pg.exec("drop table emergency_stops");
    expect(await emergencyState(db, ws)).toEqual({ available: false, channels: [] });
    // Sem a tabela, efeito externo não sai (falha fechada); o job espera sem gastar tentativa.
    expect(await emergencyReason(db, ws, "email")).toContain("Não foi possível conferir");
    const sending = await job("cadence.send");
    expect(await holdIfPaused(db, sending)).toBe(true);
    expect(await jobRow(sending.id)).toMatchObject({ status: "pending", attempts: 0 });
    expect(await holdIfPaused(db, await job("radar.collect"))).toBe(false);
  });
});

describe("WhatsApp", () => {
  it("sem emergência envia; com emergência o envio manual não chama o provedor e pode ser repetido depois", async () => {
    const { fetchSpy, message } = await whatsappSetup();
    await stop("whatsapp");
    expect((await dispatch(db, ws, message.id)).status).toBe("blocked");
    expect(fetchSpy).not.toHaveBeenCalled();
    await stop();
    expect(await dispatch(db, ws, message.id)).toMatchObject({ status: "accepted", status_detail: null });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("ativada depois do início do envio (corrida): não chama o provedor e libera a vaga", async () => {
    const { fetchSpy, message } = await whatsappSetup();
    // Liga a pausa no momento da reserva da vaga, depois de o envio já ter começado.
    const racing = { rpc: db.rpc.bind(db), from: (table: string) => {
      const query = db.from(table);
      if (table !== "webhook_events") return query;
      return { delete: () => query.delete(), insert: async (row: object) => { await stop("whatsapp"); return await query.insert(row); } };
    } } as unknown as SupabaseClient;
    expect((await dispatch(racing, ws, message.id)).status).toBe("blocked");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await q("select 1 from webhook_events")).toEqual([]);
  });

  it("envio agendado à mão: retido na reivindicação e também se a emergência ligar depois dela", async () => {
    const { fetchSpy, message } = await whatsappSetup();
    const scheduled = await job("whatsapp_scheduled_send", { messageId: message.id });
    expect(await holdIfPaused(db, scheduled)).toBe(false);
    await stop("all");
    const error = await whatsapp.handlers.whatsapp_scheduled_send(scheduled, db).catch((e) => e);
    expect(error).toBeInstanceOf(EmergencyHold);
    await parkJob(db, scheduled);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await jobRow(scheduled.id)).toMatchObject({ status: "pending", attempts: 0 });
    expect(await heldCount(db, ws)).toBe(1);
    const other = await job("whatsapp_scheduled_send", { messageId: message.id });
    expect(await holdIfPaused(db, other)).toBe(true);
  });
});

/** Liga a pausa no momento em que a vaga é reservada: o envio já começou. */
const racingOnReserve = (channel: string) => ({ rpc: db.rpc.bind(db), from: (table: string) => {
  const query = db.from(table);
  if (table !== "webhook_events") return query;
  return { delete: () => query.delete(), insert: async (row: object) => { await stop(channel); return await query.insert(row); } };
} }) as unknown as SupabaseClient;

describe("e-mail", () => {
  // Segunda-feira, 11h em São Paulo.
  const now = new Date("2027-03-08T14:00:00Z");

  async function draft() {
    await pg.query("insert into radar_settings (workspace_id, channels) values ($1,$2)", [ws, JSON.stringify({ email: {
      mode: "manual", fromEmail: "vendas@ageu.test", fromName: "Ageu", footer: "Ageu Brindes", replyTo: "r@in.ageu.test", inbound: true } })]);
    const one = async (sql: string, p: unknown[]) => (await q<{ id: string }>(`${sql} returning id`, p))[0].id;
    const stage = await one("insert into funnel_stages (workspace_id,name,kind,position) values ($1,'Oportunidade','open',1)", [ws]);
    const contact = await one("insert into contacts (workspace_id,name,email,source) values ($1,'Ana','ana@cliente.test','t')", [ws]);
    const opp = await one("insert into opportunities (workspace_id,stage_id,title,signal_reason,contact_id,inbound_at) values ($1,$2,'t','r',$3,$4)",
      [ws, stage, contact, now.toISOString()]);
    return one("insert into outreach_messages (workspace_id,opportunity_id,contact_id,channel,subject,body,context) values ($1,$2,$3,'email','Oi','Texto',$4)",
      [ws, opp, contact, JSON.stringify({ purpose: "inbound" })]);
  }
  const provider = () => {
    const send = vi.fn(async () => ({ ok: true as const, id: "p1" }));
    return { send, p: { name: "teste", send, allowsCold: true } as unknown as EmailProvider };
  };

  it("sai uma vez sem emergência no canal; com ela fica adiado e o rascunho intacto", async () => {
    const id = await draft();
    const { send, p } = provider();
    await stop("email");
    expect(await sendDraft(db, ws, id, { provider: p, now })).toMatchObject({ status: "deferred", reason: expect.stringContaining("emergência") });
    expect(send).not.toHaveBeenCalled();
    await stop("ads");
    expect((await sendDraft(db, ws, id, { provider: p, now })).status).toBe("sent");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("ativada depois da reserva: nada sai, o rascunho volta e as vagas são liberadas", async () => {
    const id = await draft();
    const { send, p } = provider();
    expect((await sendDraft(racingOnReserve("email"), ws, id, { provider: p, now })).status).toBe("deferred");
    expect(send).not.toHaveBeenCalled();
    expect((await q("select status from outreach_messages where id=$1", [id]))[0].status).toBe("draft");
    expect(await q("select 1 from webhook_events")).toEqual([]);
  });
});

describe("falha de leitura e worker", () => {
  it("sem conseguir ler a pausa, nada sai e o job agendado falha para repetir", async () => {
    const { fetchSpy, message } = await whatsappSetup();
    const broken = { rpc: db.rpc.bind(db), from: (table: string) => table !== "emergency_stops" ? db.from(table)
      : { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: "fora do ar", code: "08006" } }) }) }) },
    } as unknown as SupabaseClient;
    const scheduled = await job("whatsapp_scheduled_send", { messageId: message.id });
    await expect(whatsapp.handlers.whatsapp_scheduled_send(scheduled, broken)).rejects.toThrow("conferir a pausa");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((await q("select status from messages where id=$1", [message.id]))[0].status).toBe("failed");
  });

  it("tick retém, sem gastar tentativa, o job pego antes de a emergência ligar", async () => {
    const { fetchSpy, message } = await whatsappSetup();
    await pg.query("insert into jobs (workspace_id, kind, payload) values ($1,'whatsapp_scheduled_send',$2)", [ws, JSON.stringify({ messageId: message.id })]);
    let on = false;
    server.db = { rpc: db.rpc.bind(db), from: (table: string) => {
      const query = db.from(table);
      if (table !== "messages" || on) return query;
      // O job já passou pela reivindicação quando lê a mensagem.
      on = true;
      return { select: (cols: string) => ({ eq: (a: string, b: string) => ({ eq: (c: string, d: string) => ({ single: async () => {
        await stop("all");
        return await db.from(table).select(cols).eq(a, b).eq(c, d).single();
      } }) }) }) };
    } } as unknown as SupabaseClient;
    await tick(5000);
    // Leituras públicas (PNCP) podem sair; nenhuma chamada ao WhatsApp.
    expect(fetchSpy.mock.calls.filter((c) => String((c as unknown[])[0]).includes("graph.facebook"))).toEqual([]);
    const held = (await q<{ status: string; attempts: number; held_at: string | null }>(
      "select status, attempts, held_at from jobs where kind='whatsapp_scheduled_send'"))[0];
    expect(held).toMatchObject({ status: "pending", attempts: 0 });
    expect(held.held_at).not.toBeNull();
  }, 30_000);
});

describe("anúncios e pesquisa paga", () => {
  it("guardedFetch deixa ler e recusa escrever", async () => {
    const f = vi.fn(async () => new Response("{}"));
    const guarded = guardedFetch(db, ws, "ads", f as unknown as typeof fetch);
    await stop("ads");
    await guarded("https://graph.facebook.com/v1/1");
    await guarded("https://googleads.googleapis.com/v1/customers/1/googleAds:search", { method: "POST" });
    await expect(guarded("https://graph.facebook.com/v1/1", { method: "POST" })).rejects.toMatchObject({ status: 423 });
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("pesquisa paga não chama o provedor", async () => {
    const stream = vi.fn();
    const deps = { provider: "anthropic", model: "m", claude: { beta: { messages: { stream } } }, limit: 1e9,
      used: async () => 0, record: async () => {}, stopped: () => emergencyReason(db, ws, "research") } as unknown as SearchDeps;
    await stop("research");
    expect(await anthropicWebSearch(deps)!.search({ system: "s", prompt: "p", purpose: "t" })).toMatchObject({ error: expect.stringContaining("emergência") });
    expect(stream).not.toHaveBeenCalled();
  });
});

describe("fila e retomada", () => {
  const apply = (channels: ("all" | "whatsapp" | "ads")[], now?: Date) => applyEmergency(db, db, ws, { channels, userId: user }, now);

  it("periódico é cancelado, leitura segue e outro canal não é afetado", async () => {
    await apply(["all"]);
    const send = await job("cadence.send");
    expect(await holdIfPaused(db, send)).toBe(true);
    expect((await jobRow(send.id)).status).toBe("cancelled");
    expect(await holdIfPaused(db, await job("ads.import"))).toBe(false);
    await apply(["ads"]);
    expect(await holdIfPaused(db, await job("whatsapp_sequence_step"))).toBe(false);
  });

  it("retomada reavalia: vencida e descadastrado são cancelados, o resto sai espaçado", async () => {
    const { message, conversation, contact } = await whatsappSetup();
    const second = await queueMessage(db, ws, { conversationId: conversation, body: "b", idempotencyKey: "manual:2" });
    await apply(["whatsapp"]);
    const now = new Date();
    const stale = await job("whatsapp_scheduled_send", { messageId: message.id });
    await holdIfPaused(db, stale, now);
    await pg.query("update jobs set held_run_at = now() - interval '3 hours' where id=$1", [stale.id]);
    const fresh = await job("whatsapp_scheduled_send", { messageId: second.id });
    await holdIfPaused(db, fresh, now);
    const steps = [await job("whatsapp_sequence_step"), await job("whatsapp_sequence_step")];
    for (const s of steps) await holdIfPaused(db, s, now);

    expect(await apply(["all"], now)).toMatchObject({ held: 4, released: 0 });
    expect(await apply([], now)).toEqual({ released: 3, cancelled: 1, held: 0 });
    expect((await jobRow(stale.id)).status).toBe("cancelled");
    const times = await Promise.all([fresh, ...steps].map(async (j) => (await jobRow(j.id)).run_at.getTime()));
    expect(new Set(times).size).toBe(3);
    expect((await q("select status from messages where id=$1", [message.id]))[0].status).toBe("blocked");

    // Descadastro durante a parada cancela o agendado.
    await apply(["whatsapp"]);
    const optedOut = await job("whatsapp_scheduled_send", { messageId: second.id });
    await holdIfPaused(db, optedOut);
    await pg.query("update contacts set whatsapp_permission = 'opted_out' where id=$1", [contact]);
    // Este e o já liberado que ainda não rodou (mesma mensagem) passam pela revisão e são cancelados.
    expect(await apply([])).toMatchObject({ cancelled: 2, released: 0 });
    expect((await q("select count(*)::int n from audit_log where action like 'emergency_%'"))[0].n).not.toBe(0);
  });

  it("o que venceu sem o worker pegar também passa pela revisão", async () => {
    await apply(["whatsapp"]);
    await pg.query("insert into jobs (workspace_id, kind, run_at, payload) values ($1,'whatsapp_scheduled_send', now() - interval '1 day', $2)",
      [ws, JSON.stringify({ messageId: crypto.randomUUID() })]);
    expect(await apply([])).toEqual({ released: 0, cancelled: 1, held: 0 });
  });
});

describe("tela em configurações > saúde", () => {
  const form = (data: Record<string, string | string[]> = {}) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(data)) for (const item of [v].flat()) f.append(k, item);
    return f;
  };
  const redirectPath = async (p: Promise<unknown>) => {
    const e = await p.then(() => null, (x: Error) => x);
    return decodeURIComponent(e?.message.replace("REDIRECT ", "") ?? "");
  };

  it("o proprietário liga e depois retoma a pausa de emergência pela tela", async () => {
    expect(await emergencyReason(db, ws, "whatsapp")).toBeNull();
    const ligar = await redirectPath(setEmergency(form({ channel: "whatsapp", confirm: "on" })));
    expect(ligar).toContain("/configuracoes/saude?ok=");
    expect(await emergencyReason(db, ws, "whatsapp")).toContain("emergência");
    expect(await emergencyReason(db, ws, "email")).toBeNull();

    const retomar = await redirectPath(setEmergency(form({ mode: "resume", confirm: "on" })));
    expect(retomar).toContain("/configuracoes/saude?ok=");
    expect(await emergencyReason(db, ws, "whatsapp")).toBeNull();
    await expect(assertNotStopped(db, ws, "whatsapp")).resolves.toBeUndefined();
  });

  it("exige a confirmação e ao menos um canal antes de gravar", async () => {
    expect(await redirectPath(setEmergency(form({ channel: "whatsapp" })))).toContain("erro=");
    expect(await redirectPath(setEmergency(form({ confirm: "on" })))).toContain("erro=");
    expect(await emergencyReason(db, ws, "whatsapp")).toBeNull();
  });

  it("quem não é proprietário não chega à ação: requireContext recusa antes de gravar", async () => {
    ctx.role = "commercial_manager";
    await expect(setEmergency(form({ channel: "whatsapp", confirm: "on" }))).rejects.toThrow("NOT_FOUND");
    expect(await emergencyReason(db, ws, "whatsapp")).toBeNull();
  });
});
