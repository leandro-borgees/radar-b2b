/** R38-02: o diretor aciona Skills além de oportunidade, e só delega sozinho em AUTO LIMITADO. */
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { canApprove, decideItem } from "@/modules/director/decisions";
import { autoDelegate } from "@/modules/director/delegation";
import { CATALOG } from "@/modules/skills/catalog";
import { installCatalog } from "@/modules/skills/service";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

let pg: PGlite, db: SupabaseClient, ws: string, user: string, signal: string;
const q = async <T = Record<string, string>>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;
const day = "2027-01-11";
const publish = (autonomy: string) => q(`update skill_versions set status='published', content=jsonb_set(content,'{autonomy}',to_jsonb($2::text)), published_at=now()
  where workspace_id=$1 and skill_id=(select id from skills where workspace_id=$1 and slug='qualificar-empresa')`, [ws, autonomy]);
const item = async (key: string) => (await q<{ id: string }>(`insert into director_items (workspace_id,day,key,title,href,score,reasons,next_action)
  values ($1,$2,$3,'Sinal novo','/sinais',20,'[{"factor":"sinal","points":20,"reason":"x"}]','Avaliar') returning id`, [ws, day, key]))[0].id;

beforeAll(async () => {
  pg = await freshDb();
  db = pgClient(pg);
  ({ ws, user } = await seedWorkspace(pg, "dd"));
  await installCatalog(db, ws, user);
  signal = (await q<{ id: string }>(`insert into signals (workspace_id,kind,company_name,description,source_name,dedupe_key)
    values ($1,'exhibiting','Acme','Confirmou estande em feira','site oficial','k1') returning id`, [ws]))[0].id;
}, 60_000);

describe("delegação do diretor", () => {
  it("sugestão não roda sozinha; aprovada, roda a Skill de pesquisa", async () => {
    await publish("suggest");
    const id = await item(`signal:${signal}`);
    expect(await autoDelegate(db, ws, day)).toBe(0);
    expect(canApprove(`signal:${signal}`)).toBe(true);
    expect(canApprove("approval:x")).toBe(false);
    expect(await decideItem(db, ws, id, "approve", user, "")).toBe(true);
    const [t] = await q<{ kind: string; input: { input: unknown } }>("select kind,input from agent_tasks where id=(select skill_task_id from director_items where id=$1)", [id]);
    expect(t).toMatchObject({ kind: "skill.run", input: { input: { empresa: "Acme", fonte: "site oficial" } } });
    const [s] = await q<{ status: string }>("select status from signals where id=$1", [signal]);
    expect(s.status).toBe("new");
  });

  it("em AUTO LIMITADO delega uma vez, sem autor, e não repete", async () => {
    const other = (await q<{ id: string }>(`insert into signals (workspace_id,kind,company_name,description,source_name,dedupe_key)
      values ($1,'exhibiting','Beta','Vai expor na feira','site oficial','k2') returning id`, [ws]))[0].id;
    await q("delete from skill_versions where workspace_id=$1 and skill_id=(select id from skills where workspace_id=$1 and slug='qualificar-empresa')", [ws]);
    await q(`insert into skill_versions (workspace_id,skill_id,number,status,content,content_hash)
      select $1,id,2,'published',$2::jsonb,'h' from skills where workspace_id=$1 and slug='qualificar-empresa'`,
      [ws, JSON.stringify({ ...CATALOG.find((c) => c.slug === "qualificar-empresa")!.spec, autonomy: "auto_limited" })]);
    const id = await item(`signal:${other}`);
    expect(await autoDelegate(db, ws, day)).toBe(1);
    expect(await autoDelegate(db, ws, day)).toBe(0);
    const [row] = await q<{ status: string; created_by: string | null }>(
      "select d.status,t.created_by from director_items d join agent_tasks t on t.id=d.skill_task_id where d.id=$1", [id]);
    expect(row).toEqual({ status: "approved", created_by: null });
  });
});
