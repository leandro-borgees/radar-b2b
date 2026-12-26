/** Bloqueio da carteira protegida por operação: desligado por padrão, só o proprietário muda. */
import { describe, expect, it } from "vitest";
import { asUser, freshDb, seedWorkspace } from "./db-harness";

describe("bloqueio da carteira protegida", { timeout: 60_000 }, () => {
  it("padrão desligado; liga por operação; exceção libera; gerente não muda; auditado", async () => {
    const pg = await freshDb();
    const a = await seedWorkspace(pg, "cart-a"), b = await seedWorkspace(pg, "cart-b");
    const one = async (sql: string, p: unknown[]) => (await pg.query<{ id: string }>(sql, p)).rows[0].id;
    const company = async (ws: string) => {
      await pg.query("insert into protected_accounts (workspace_id,company_name) values ($1,'Acme Fictícia')", [ws]);
      return one("insert into companies (workspace_id,name) values ($1,'acme fictícia') returning id", [ws]);
    };
    const ca = await company(a.ws), cb = await company(b.ws);
    const blocked = async (ws: string, c: string) =>
      (await pg.query<{ r: boolean | null }>("select is_company_protected($1,$2) r", [ws, c])).rows[0].r;
    expect(await blocked(a.ws, ca)).toBe(false);

    const manager = crypto.randomUUID();
    await pg.query("insert into auth.users (id,email) values ($1,'g@teste.invalid')", [manager]);
    await pg.query("insert into memberships (workspace_id,user_id,role) values ($1,$2,'commercial_manager')", [a.ws, manager]);
    const turnOn = "insert into wallet_settings (workspace_id,block_enabled) values ($1,true)";
    await expect(asUser(pg, manager, () => pg.query(turnOn, [a.ws]))).rejects.toThrow(/row-level security/);
    await expect(asUser(pg, b.user, () => pg.query(turnOn, [a.ws]))).rejects.toThrow(/row-level security/);
    await asUser(pg, a.user, () => pg.query(turnOn, [a.ws]));

    expect(await blocked(a.ws, ca)).toBe(true);
    expect(await blocked(b.ws, cb)).toBe(false);
    expect(await asUser(pg, b.user, () => blocked(a.ws, ca))).toBeNull();
    expect((await pg.query("select 1 from audit_log where workspace_id=$1 and entity='wallet_settings'", [a.ws])).rows).toHaveLength(1);

    await pg.query("insert into protection_exceptions (workspace_id,company_id,justification,expires_at) values ($1,$2,'liberado pela gestão','2099-01-01')", [a.ws, ca]);
    expect(await blocked(a.ws, ca)).toBe(false);
  });
});
