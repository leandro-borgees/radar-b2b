import { expect, it } from "vitest";
import { asUser, freshDb, seedWorkspace } from "./db-harness";

it("a API não escolhe quem aprovou um material", async () => {
  const pg = await freshDb();
  const { ws, user } = await seedWorkspace(pg, "autoria");
  const other = crypto.randomUUID();
  await asUser(pg, user, async () => {
    const asset = (await pg.query<{ id: string }>(
      "insert into creative_assets (workspace_id, kind, body, source) values ($1,'post','x','rules') returning id", [ws])).rows[0].id;
    const forged = await pg.query<{ approved_by: string | null }>(
      "update creative_assets set approved_by = $2 where id = $1 returning approved_by", [asset, other]);
    expect(forged.rows[0].approved_by).toBeNull();
    const approved = await pg.query<{ approved_by: string }>(
      "update creative_assets set status = 'approved', approved_by = $2 where id = $1 returning approved_by", [asset, other]);
    expect(approved.rows[0].approved_by).toBe(user);
  });
  await pg.close();
}, 60_000);
