import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendAlerts } from "@/modules/alerts/send";
import { parseAlerts } from "@/modules/alerts/settings";
import type { EmailProvider, Mail, SendResult } from "@/modules/cadence/provider";
import { beat, heartbeatGap, raiseAlerts } from "@/modules/health/service";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

describe("alertas por e-mail ao operador", () => {
  let pg: PGlite, db: SupabaseClient, ws: string;
  const outbox: Mail[] = [];
  let next: SendResult | null = null;
  const provider: EmailProvider = { name: "fake", allowsCold: false, async send(m) {
    outbox.push(m);
    const r = next ?? { ok: true as const, id: `p${outbox.length}` };
    next = null;
    return r;
  } };
  // 11h em São Paulo.
  const at = (day: number, hour = 14) => new Date(Date.UTC(2027, 2, day, hour));
  const run = (now: Date, p: EmailProvider | null = provider) => sendAlerts(db, { provider: p, now });
  const save = (alerts: object) => pg.query(
    "insert into radar_settings (workspace_id,channels,automations_paused) values ($1,$2,false) on conflict (workspace_id) do update set channels=$2",
    [ws, JSON.stringify({ email: { mode: "off", fromEmail: "radar@op.test" }, alerts })]);
  const connection = (name: string) => pg.query(
    "insert into connections (workspace_id,provider,external_account_id,status,display_name) values ($1,'whatsapp',$2,'error','Teste')", [ws, name]);
  const on = { enabled: true, recipients: ["dono@op.test"], cooldownMinutes: 60 };

  beforeAll(async () => {
    pg = await freshDb();
    ({ ws } = await seedWorkspace(pg, "alerta"));
    db = pgClient(pg);
    await connection("a1");
  });

  it("nasce desligado e sem provedor não envia nem reserva", async () => {
    expect(parseAlerts({}).enabled).toBe(false);
    expect(parseAlerts({ alerts: { enabled: true, recipients: ["x"] } }).enabled).toBe(false);
    await save({ recipients: ["dono@op.test"] });
    expect(await run(at(8))).toBe(0);
    await save(on);
    expect(await run(at(8), null)).toBe(0);
    expect(outbox).toHaveLength(0);
  });

  it("silêncio, envio único com link, dedupe e intervalo", async () => {
    await save(on);
    expect(await run(at(8, 2))).toBe(0); // 23h em São Paulo
    expect((await Promise.all([run(at(8)), run(at(8))])).reduce((a, b) => a + b)).toBe(1);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ to: "dono@op.test" });
    expect(outbox[0].text).toContain("/configuracoes/conexoes");
    expect(await run(at(8, 16))).toBe(0); // mesmos itens
    await connection("a2");
    expect(await run(at(8, 16))).toBe(1); // item novo, intervalo vencido
    await connection("a3");
    expect(await run(new Date(at(8, 16).getTime() + 60_000))).toBe(0); // dentro do intervalo
    expect(outbox).toHaveLength(2);
    expect((await pg.query("select 1 from audit_log where action='alert_email_sent'")).rows).toHaveLength(2);
  });

  it("'aguardar' do provedor libera para o próximo ciclo", async () => {
    next = { ok: false, kind: "rate_limited", error: "429" };
    expect(await run(at(9))).toBe(0);
    expect(await run(at(9))).toBe(1);
  });

  it("processamento parado vira alerta interno e e-mail na volta", async () => {
    await save({ ...on, categories: ["worker_heartbeat"] });
    await beat(db, {}, at(10, 12));
    expect(await heartbeatGap(db, at(10, 12))).toBeNull();
    expect(await heartbeatGap(db, at(10, 14))).toBe(120);
    await raiseAlerts(db, at(10, 14), 120);
    outbox.length = 0;
    expect(await run(at(10, 14))).toBe(1);
    expect(outbox[0].text).toContain("120 min sem rodar");
  });
});
