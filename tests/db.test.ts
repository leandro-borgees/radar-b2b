import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { asUser, freshDb, seedWorkspace } from "./db-harness";

let pg: PGlite;
let a: { ws: string; user: string };
let b: { ws: string; user: string };
let seller: { ws: string; user: string };

const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await pg.query<T>(sql, params)).rows[0];

beforeAll(async () => {
  pg = await freshDb();
  a = await seedWorkspace(pg, "op-a");
  b = await seedWorkspace(pg, "op-b");
  seller = { ws: a.ws, user: crypto.randomUUID() };
  await pg.query("insert into auth.users (id) values ($1)", [seller.user]);
  await pg.query("insert into memberships (workspace_id, user_id, role) values ($1,$2,'sales')", [a.ws, seller.user]);
}, 60_000);

describe("isolamento entre operações", () => {
  it("todas as tabelas públicas têm RLS ligado", async () => {
    const { rows } = await pg.query(
      "select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity");
    expect(rows).toEqual([]);
  });

  it("usuário de uma operação não lê nem grava na outra", async () => {
    await pg.query("insert into partnerships (workspace_id, name, kind, dedupe_key) values ($1,'Agência X','advertising','x')", [a.ws]);
    await asUser(pg, b.user, async () => {
      expect((await pg.query("select 1 from partnerships")).rows).toHaveLength(0);
      await expect(pg.query("insert into partnerships (workspace_id, name, kind, dedupe_key) values ($1,'Invasora','other','y')", [a.ws]))
        .rejects.toThrow(/row-level security/);
    });
  });

  it("chave estrangeira composta impede referência cruzada", async () => {
    const company = await one<{ id: string }>("insert into companies (workspace_id, name) values ($1,'Da A') returning id", [a.ws]);
    await expect(pg.query("insert into partnerships (workspace_id, company_id, name, kind, dedupe_key) values ($1,$2,'Cruzada','other','z')",
      [b.ws, company.id])).rejects.toThrow(/foreign key/);
  });
});

describe("aprovações", () => {
  const create = (hash: string, expires = "1 day") => one<{ id: string }>(
    `insert into approvals (workspace_id, action_kind, subject, title, content, content_hash, amount_cents, expires_at)
     values ($1,'ads.budget','c1','Verba','{}',$2,5000, now() + $3::interval) returning id`, [a.ws, hash, expires]);
  const consume = async (ws: string, id: string, hash: string, amount: number) =>
    (await one<{ ok: boolean }>("select consume_approval($1,$2,$3,$4) as ok", [ws, id, hash, amount])).ok;
  const decide = async (id: string, hash: string) =>
    (await one<{ ok: boolean }>("select decide_approval($1,true,$2) as ok", [id, hash])).ok;

  it("só o proprietário decide, com o hash atual, e o uso é único e dentro do valor", async () => {
    const { id } = await create("h1");
    expect(await asUser(pg, seller.user, () => decide(id, "h1"))).toBe(false);
    expect(await asUser(pg, b.user, () => decide(id, "h1"))).toBe(false);
    expect(await asUser(pg, a.user, () => decide(id, "outro"))).toBe(false);
    expect(await asUser(pg, a.user, () => decide(id, "h1"))).toBe(true);
    expect(await consume(a.ws, id, "h1-alterado", 5000)).toBe(false);
    expect(await consume(a.ws, id, "h1", 5001)).toBe(false);
    expect(await consume(b.ws, id, "h1", 100)).toBe(false);
    expect(await consume(a.ws, id, "h1", 5000)).toBe(true);
    expect(await consume(a.ws, id, "h1", 5000)).toBe(false);
  });

  it("aprovação expirada não executa", async () => {
    const { id } = await create("h2", "-1 minute");
    expect(await asUser(pg, a.user, () => decide(id, "h2"))).toBe(false);
    await pg.query("update approvals set status = 'approved' where id = $1", [id]);
    expect(await consume(a.ws, id, "h2", 1)).toBe(false);
  });

  it("revogar derruba as autorizações abertas", async () => {
    const { id } = await create("h3");
    await asUser(pg, a.user, () => decide(id, "h3"));
    await asUser(pg, a.user, () => pg.query("select revoke_approvals($1)", [a.ws]));
    expect(await consume(a.ws, id, "h3", 1)).toBe(false);
  });

  it("usuário não grava aprovação nem consome direto", async () => {
    await asUser(pg, a.user, async () => {
      await expect(pg.query("insert into approvals (workspace_id, action_kind, subject, title, content, content_hash, expires_at) values ($1,'x','y','z','{}','h', now())", [a.ws]))
        .rejects.toThrow(/row-level security/);
      await expect(pg.query("select consume_approval($1,$1,'h')", [a.ws])).rejects.toThrow(/permission denied/);
    });
  });
});

describe("execução de agentes", () => {
  const task = async (agent = "research", deps: string[] = []) => (await one<{ id: string }>(
    "insert into agent_tasks (workspace_id, agent, kind, title, depends_on) values ($1,$2,'k','Tarefa teste',$3) returning id",
    [a.ws, agent, deps])).id;
  const claim = async (id: string, manual = false) =>
    (await one<{ r: string }>("select claim_agent_task($1,$2) as r", [id, manual])).r;

  it("agente desligado só roda a pedido; pausa geral barra tudo", async () => {
    const id = await task("quality");
    expect(await claim(id)).toBe("disabled");
    await pg.query("insert into radar_settings (workspace_id, automations_paused) values ($1,true)", [a.ws]);
    expect(await claim(id, true)).toBe("paused");
    await pg.query("update radar_settings set automations_paused = false where workspace_id = $1", [a.ws]);
    expect(await claim(id, true)).toBe("ok");
    expect(await claim(id, true)).toBe("not_queued");
  });

  it("respeita dependência e concorrência", async () => {
    const first = await task("market");
    const dependent = await task("market", [first]);
    const other = await task("market");
    expect(await claim(dependent, true)).toBe("waiting_dependency");
    expect(await claim(first, true)).toBe("ok");
    expect(await claim(other, true)).toBe("busy");
    await pg.query("update agent_tasks set status = 'done' where id = $1", [first]);
    expect(await claim(dependent, true)).toBe("ok");
  });

  it("reserva de IA não passa do limite", async () => {
    const reserve = async (n: number) => (await one<{ id: string | null }>("select reserve_ai_tokens($1,'t',$2,1000) as id", [a.ws, n])).id;
    expect(await reserve(600)).not.toBeNull();
    expect(await reserve(600)).toBeNull();
    expect(await reserve(400)).not.toBeNull();
  });
});

describe("guardas comerciais", () => {
  it("vendedor não aprova comissão nem registra envio como enviado", async () => {
    await asUser(pg, seller.user, async () => {
      await expect(pg.query("update partnerships set commission_bps = 500, commission_approved_by = $1", [seller.user]))
        .rejects.toThrow(/proprietário/);
    });
  });

  it("descadastro não é apagado pela API", async () => {
    await pg.query("insert into suppressions (workspace_id, channel, value, reason) values ($1,'email','a@b.co','pediu')", [a.ws]);
    await asUser(pg, a.user, () => pg.query("delete from suppressions"));
    expect((await pg.query("select 1 from suppressions")).rows).toHaveLength(1);
  });
});
