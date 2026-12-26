import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { confirmRemoved, linkCampaign, loadLinks, pauseLinkedAds, prepareDrafts, unpausedPlans, withdrawalText } from "@/modules/seasonal/links";
import { approvePlan, audience, cancelPlan, createLandingDraft, createPlan, loadPlans, syncPlans } from "@/modules/seasonal/service";
import { asUser, freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

vi.mock("@/modules/ads/connections", async (original) => ({
  ...await original<typeof import("@/modules/ads/connections")>(), metaToken: async () => "m",
}));

const TZ = "America/Sao_Paulo";
const now = new Date("2027-06-01T12:00:00Z");
let pg: PGlite, db: SupabaseClient, n = 0;
beforeAll(async () => { pg = await freshDb(); db = pgClient(pg); });

const id = async (sql: string, p: unknown[]) => (await pg.query<{ id: string }>(`${sql} returning id`, p)).rows[0].id;
const rows = async <T = Record<string, string>>(sql: string, p: unknown[] = []) => (await pg.query<T>(sql, p)).rows;

function session(user: string): SupabaseClient {
  return {
    rpc: (name: string, args: Record<string, unknown>) => asUser(pg, user, async () => await db.rpc(name, args)),
    from: (table: string) => ({
      insert: (row: object) => ({ select: (cols: string) => ({ single: () =>
        asUser(pg, user, async () => await db.from(table).insert(row).select(cols).single()) }) }),
    }),
  } as unknown as SupabaseClient;
}

async function scene(budget: number | null = 60_000) {
  const k = ++n;
  const { ws, user } = await seedWorkspace(pg, `vinculo${k}`);
  const company = async (name: string, permission = "unknown", bought = true) => {
    const c = await id("insert into companies (workspace_id,name,segment) values ($1,$2,'Escolas')", [ws, name]);
    const contact = await id("insert into contacts (workspace_id,company_id,name,phone,source,whatsapp_permission) values ($1,$2,$3,$4,'t',$5)",
      [ws, c, `P ${name}`, `+55119${k}${String(++n).padStart(7, "0")}`, permission]);
    if (bought) await pg.query("insert into past_orders (workspace_id,company_id,ordered_on,item,external_key) values ($1,$2,'2026-12-01','Caneca',$3)", [ws, c, name]);
    return { id: c, contact };
  };
  const event = await id("insert into calendar_events (workspace_id,name,year,month,starts_on,source_name) values ($1,'Natal',2027,12,'2027-12-25','t')", [ws]);
  const planId = (await createPlan(db, ws, event, { userId: user, timezone: TZ, now, budgetCents: budget })).id;
  const plan = async () => (await loadPlans(db, ws)).find((p) => p.id === planId)!;
  const prepare = async () => prepareDrafts(db, ws, await plan(), { userId: user, siteBase: "http://x" });
  const links = async () => (await loadLinks(db, ws, planId))!;
  return { ws, user, event, planId, plan, company, prepare, links };
}

/** Meta falsa mínima. */
function meta(account: string, writeFails = false) {
  let status = "ACTIVE", down = false;
  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    if (init?.method === "POST") {
      if (writeFails) { down = true; throw new Error("tempo esgotado"); }
      status = "PAUSED";
      return new Response(JSON.stringify({ success: true }));
    }
    if (down) throw new Error("fora do ar");
    if (String(input).includes("/adsets")) return new Response(JSON.stringify({ data: [] }));
    return new Response(JSON.stringify({ account_id: account, status, daily_budget: "2000" }));
  }) as unknown as typeof globalThis.fetch;
}

async function liveAd(s: Awaited<ReturnType<typeof scene>>) {
  const account = `77${++n}`;
  const conn = await id("insert into connections (workspace_id,provider,external_account_id,display_name,status,config) values ($1,'instagram_ads',$2,'Conta','connected','{\"currency\":\"BRL\"}')", [s.ws, account]);
  const campaign = await id("insert into campaigns (workspace_id,channel,name,connection_id,daily_budget_cents,external_id,status) values ($1,'instagram','No ar',$2,2000,$3,'paused')", [s.ws, conn, `88${n}`]);
  await linkCampaign(db, s.ws, s.planId, campaign, s.user);
  return { account, campaign };
}

describe("rascunhos da campanha", () => {
  it("prepara anúncio, peças e material uma única vez, também depois de remarcar", async () => {
    const s = await scene();
    await s.company("Boa");
    await pg.query("insert into products (workspace_id,name,slug,published,available,min_quantity) values ($1,'Caneca','caneca',true,true,50)", [s.ws]);
    await approvePlan(db, s.ws, s.planId, s.user, TZ, now);
    const notes = await s.prepare();
    expect(notes.join(" ")).toContain("rascunho");
    expect(await s.prepare()).toEqual([]);
    await pg.query("update calendar_events set starts_on='2027-12-20' where id=$1", [s.event]);
    await syncPlans(db, s.ws);
    await approvePlan(db, s.ws, s.planId, s.user, TZ, now);
    await s.prepare();
    expect(await rows("select status, daily_budget_cents::int as d from campaigns where workspace_id=$1", [s.ws])).toEqual([{ status: "draft", d: 1000 }]);
    const assets = await rows("select status, source from creative_assets where workspace_id=$1", [s.ws]);
    expect(assets).toEqual(Array(3).fill({ status: "draft", source: "rules" }));
    expect((await rows("select status from materials where workspace_id=$1", [s.ws])).every((m) => m.status === "draft")).toBe(true);
    expect(await rows("select 1 from materials where workspace_id=$1", [s.ws])).toHaveLength(1);
    expect((await s.links()).filter((l) => l.ref_id).map((l) => l.kind)).toEqual(expect.arrayContaining(["campaign", "brief"]));
  });

  it("sem orçamento não inventa verba de anúncio", async () => {
    const s = await scene(null);
    const notes = await s.prepare();
    expect(notes.join(" ")).toContain("orçamento");
    expect(await rows("select 1 from campaigns where workspace_id=$1", [s.ws])).toEqual([]);
  });
});

describe("cancelamento", () => {
  it("cancela agendadas, registra retirada, interrompe A/B e encerra só a cadência da campanha", async () => {
    const s = await scene();
    const good = await s.company("Boa");
    await approvePlan(db, s.ws, s.planId, s.user, TZ, now);
    await s.prepare();
    const assets = (await rows("select id from creative_assets where workspace_id=$1", [s.ws])).map((a) => a.id);
    const pub = (asset: string, status: string) => id(
      "insert into piece_publications (workspace_id,asset_id,channel,scheduled_at,status,code,published_at,published_by) values ($1,$2,'instagram','2027-09-01',$3,$4,$5,$6)",
      [s.ws, asset, status, `c${++n}`, status === "published" ? now : null, status === "published" ? s.user : null]);
    const scheduled = await pub(assets[0], "scheduled");
    await pub(assets[1], "published");

    const slug = await createLandingDraft(db, s.ws, s.planId);
    const page = (await rows("select id from landing_pages where slug=$1 and workspace_id=$2", [slug, s.ws]))[0].id;
    const version = (num: number) => id("insert into landing_page_versions (workspace_id,page_id,number,content) values ($1,$2,$3,'{}')", [s.ws, page, num]);
    await pg.query("update landing_pages set published=true where id=$1", [page]);
    await pg.query("insert into landing_experiments (workspace_id,page_id,hypothesis,version_a,version_b,min_sample) values ($1,$2,'hipótese de teste',$3,$4,50)",
      [s.ws, page, await version(1), await version(2)]);

    const stage = await id("insert into funnel_stages (workspace_id,name,position,kind) values ($1,'Teste',90,'open')", [s.ws]);
    const enrol = async (purpose: string) => {
      const cadence = await id("insert into cadences (workspace_id,name,purpose) values ($1,$2,$2)", [s.ws, purpose]);
      const opp = await id("insert into opportunities (workspace_id,company_id,stage_id,title,signal_reason) values ($1,$2,$3,'o','r')", [s.ws, good.id, stage]);
      return id("insert into cadence_enrollments (workspace_id,cadence_id,opportunity_id,contact_id,dedupe_key) values ($1,$2,$3,$4,$5)",
        [s.ws, cadence, opp, good.contact, purpose]);
    };
    const season = await enrol("repurchase");
    const proposal = await enrol("proposal");

    const report = await cancelPlan(db, s.ws, s.planId, "teste");
    expect(report).toMatchObject({ scheduledCancelled: 1, toRemove: 1, cadences: 1 });
    expect((await rows("select status from piece_publications where id=$1", [scheduled]))[0].status).toBe("cancelled");
    expect((await rows("select status from landing_experiments where page_id=$1", [page]))[0].status).toBe("interrupted");
    expect((await rows("select action from landing_publications where page_id=$1", [page]))).toEqual([{ action: "unpublish" }]);
    expect((await rows("select status from cadence_enrollments where id=$1", [season]))[0].status).toBe("stopped");
    expect((await rows("select status from cadence_enrollments where id=$1", [proposal]))[0].status).toBe("active");
    const pending = (await s.links()).find((l) => l.kind === "publication")!;
    expect(pending.state).toBe("unpublish_pending");
    await confirmRemoved(db, s.ws, pending.id, s.user);
    expect((await s.links()).find((l) => l.kind === "publication")!.state).toBe("unpublished");
  });

  it("sem proprietário fica pendente; o proprietário pausa e só então consta pausado", async () => {
    const s = await scene();
    const ad = await liveAd(s);
    const report = await cancelPlan(db, s.ws, s.planId, "teste");
    expect(report.ads[0].state).toBe("pause_pending");
    expect(withdrawalText(report)).toContain("NÃO pausado");
    const fetch = meta(ad.account);
    const [done] = await pauseLinkedAds(db, s.ws, s.planId, { owner: session(s.user), userId: s.user, timeZone: TZ, liveAds: true, fetch });
    expect(done.state).toBe("paused");
    expect((await s.links())[0].state).toBe("paused");
  });

  it("envio sem confirmação não vira pausa", async () => {
    const s = await scene();
    const ad = await liveAd(s);
    const report = await cancelPlan(db, s.ws, s.planId, "teste",
      { owner: session(s.user), userId: s.user, timeZone: TZ, liveAds: true, fetch: meta(ad.account, true) });
    expect(report.ads[0].state).toBe("pause_uncertain");
    expect((await s.plan()).status).toBe("cancelled");
  });

  it("anúncio aprovado e não enviado deixa de ser publicável", async () => {
    const s = await scene();
    await s.prepare();
    await pg.query("update campaigns set status='approved' where workspace_id=$1", [s.ws]);
    await cancelPlan(db, s.ws, s.planId, "teste");
    expect((await rows("select status from campaigns where workspace_id=$1", [s.ws]))[0].status).toBe("draft");
  });

  it("publicação em andamento fica pendente e não vira rascunho no meio do envio", async () => {
    const s = await scene();
    await s.prepare();
    await pg.query("update campaigns set status='publishing' where workspace_id=$1", [s.ws]);
    const report = await cancelPlan(db, s.ws, s.planId, "teste");
    expect(report.ads[0].state).toBe("pause_pending");
    expect((await rows("select status from campaigns where workspace_id=$1", [s.ws]))[0].status).toBe("publishing");
    expect((await unpausedPlans(db, s.ws)).has(s.planId)).toBe(true);
  });

  it.each([false, true])("remarcar e cancelar encerra a cadência da campanha (retomada: %s)", async (resumed) => {
    const s = await scene();
    const good = await s.company("Boa");
    await approvePlan(db, s.ws, s.planId, s.user, TZ, now);
    const stage = await id("insert into funnel_stages (workspace_id,name,position,kind) values ($1,'Teste',90,'open')", [s.ws]);
    const cadence = await id("insert into cadences (workspace_id,name,purpose) values ($1,'r','repurchase')", [s.ws]);
    const opp = await id("insert into opportunities (workspace_id,company_id,stage_id,title,signal_reason) values ($1,$2,$3,'o','r')", [s.ws, good.id, stage]);
    const enrollment = await id("insert into cadence_enrollments (workspace_id,cadence_id,opportunity_id,contact_id,dedupe_key) values ($1,$2,$3,$4,'x')",
      [s.ws, cadence, opp, good.contact]);
    const status = async () => (await rows("select status from cadence_enrollments where id=$1", [enrollment]))[0].status;
    await pg.query("update calendar_events set starts_on='2027-12-20' where id=$1", [s.event]);
    await syncPlans(db, s.ws);
    expect(await status()).toBe("paused");
    if (resumed) await pg.query("update cadence_enrollments set status='active', stop_reason=null where id=$1", [enrollment]);
    await cancelPlan(db, s.ws, s.planId, "teste");
    expect(await status()).toBe("stopped");
  });

  it("sem a migração 0047 planeja, aprova e cancela", async () => {
    const s = await scene();
    await s.company("Boa");
    await pg.query("alter table seasonal_links rename to seasonal_links_off");
    try {
      expect(await loadLinks(db, s.ws, s.planId)).toBeNull();
      await approvePlan(db, s.ws, s.planId, s.user, TZ, now);
      expect((await s.prepare())[0]).toContain("0047");
      await cancelPlan(db, s.ws, s.planId, "teste");
      expect((await s.plan()).status).toBe("cancelled");
    } finally {
      await pg.query("alter table seasonal_links_off rename to seasonal_links");
    }
  });
});

describe("público com perfil ideal e sinais", () => {
  it("só quando pedido, sem quem se descadastrou e sem chamar de comprador", async () => {
    const s = await scene();
    const buyer = await s.company("Comprou");
    const icp = await s.company("Perfil", "unknown", false);
    await s.company("Saiu", "opted_out", false);
    await pg.query("insert into radar_settings (workspace_id,segments,icp_confirmed_at) values ($1,'{Escolas}',now()) on conflict (workspace_id) do update set segments=excluded.segments, icp_confirmed_at=now()", [s.ws]);
    expect((await audience(db, s.ws, s.planId, TZ)).eligible.map((m) => m.companyId)).toEqual([buyer.id]);
    const wide = await audience(db, s.ws, s.planId, TZ, { prospects: true });
    expect(wide.eligible.find((m) => m.companyId === icp.id)!.basis).toBe("Perfil ideal: segmento Escolas");
    expect(wide.excluded.map((m) => m.company)).toContain("Saiu");
    expect(await approvePlan(db, s.ws, s.planId, s.user, TZ, now, { prospects: true })).toBe(2);
  });
});
