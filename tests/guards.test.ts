import { expect, it } from "vitest";
import { asUser, freshDb, seedWorkspace } from "./db-harness";

it("a API não escolhe quem aprovou um material nem quem verificou um edital", async () => {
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

    const tender = await pg.query<{ id: string; eligibility_checked_by: string }>(
      `insert into public_tenders (workspace_id, external_id, agency, object, url, eligibility, eligibility_checked_by)
       values ($1,'e1','Órgão','Objeto','https://pncp.gov.br/x','verified',$2) returning id, eligibility_checked_by`, [ws, other]);
    expect(tender.rows[0].eligibility_checked_by).toBe(user);
    const changed = await pg.query<{ eligibility_checked_by: string }>(
      "update public_tenders set eligibility_checked_by = $2 where id = $1 returning eligibility_checked_by", [tender.rows[0].id, other]);
    expect(changed.rows[0].eligibility_checked_by).toBe(user);
  });
  await pg.close();
}, 60_000);
