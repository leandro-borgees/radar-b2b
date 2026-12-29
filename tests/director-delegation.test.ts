/** R38-02: o diretor aciona Skills além de oportunidade, e só delega sozinho em AUTO LIMITADO. */
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { canApprove, decideItem } from "@/modules/director/decisions";
import { autoDelegate } from "@/modules/director/delegation";
import { CATALOG } from "@/modules/skills/catalog";
import { PROCESS_CATALOG } from "@/modules/processes/catalog";
import { createProcess, publishVersion, setState } from "@/modules/processes/service";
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

describe("o diretor inicia processos só no modo configurado", () => {
  const runs = () => q<{ slot: string; created_by: string | null }>("select slot,created_by from process_runs where workspace_id=$1", [ws]);
  const meeting = () => item(`meeting:${crypto.randomUUID()}`);
  let n = 0;
  /** Publica o processo "reuniao" (só tarefas de pessoa) com a autonomia pedida. */
  async function process(autonomy: "suggest" | "approval" | "auto_limited") {
    await q("delete from process_runs where workspace_id=$1", [ws]);
    await q("update processes set slug=slug||$2, state='off' where workspace_id=$1 and slug='reuniao'", [ws, `-${++n}`]);
    const spec = PROCESS_CATALOG.find((c) => c.slug === "reuniao")!.spec;
    const p = await createProcess(db, ws, "reuniao", { ...spec, autonomy, delegation: { ...spec.delegation, computer: true, commitment: false } }, user);
    await publishVersion(db, ws, p.versionId, user);
    await setState(db, ws, p.processId, "active");
  }

  it("sugestão nunca executa, nem depois de aprovar o item", async () => {
    await process("suggest");
    const id = await meeting();
    expect(await autoDelegate(db, ws, day)).toBe(0);
    expect(await decideItem(db, ws, id, "approve", user, "")).toBe(true);
    expect(await runs()).toHaveLength(0);
  });

  it("com aprovação: só depois de aprovar, e uma execução por vez", async () => {
    await process("approval");
    const first = await meeting(), second = await meeting();
    expect(await autoDelegate(db, ws, day)).toBe(0);
    await decideItem(db, ws, first, "approve", user, "");
    await decideItem(db, ws, second, "approve", user, "");
    expect(await runs()).toHaveLength(1);
  });

  it("automático limitado inicia uma vez só; emergência total impede", async () => {
    await process("auto_limited");
    await meeting();
    await q("insert into emergency_stops (workspace_id,channels) values ($1,'{all}') on conflict (workspace_id) do update set channels='{all}'", [ws]);
    expect(await autoDelegate(db, ws, day)).toBe(0);
    await q("update emergency_stops set channels='{}' where workspace_id=$1", [ws]);
    expect(await autoDelegate(db, ws, day)).toBe(1);
    expect(await autoDelegate(db, ws, day)).toBe(0);
    expect(await runs()).toEqual([{ slot: `diretor:auto:${day}`, created_by: null }]);
  });
});
