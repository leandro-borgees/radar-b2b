/**
 * Volume LOCAL (PGlite em memória, um processo): só mede e registra, sem meta de desempenho.
 * Não representa o Supabase real (rede, PostgREST, conexões concorrentes). Ligado com VOLUME=1.
 */
import { describe, expect, it } from "vitest";
import { previewPurge } from "@/modules/privacy/retention";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const N = Number(process.env.VOLUME_N ?? 5000);

describe.runIf(process.env.VOLUME)("volume local", () => {
  it(`${N} leads e ${N} jobs por operação, duas operações`, { timeout: 600_000 }, async () => {
    const pg = await freshDb();
    const spaces = [await seedWorkspace(pg, "vol-a"), await seedWorkspace(pg, "vol-b")];
    const db = pgClient(pg);
    const out: Record<string, string> = {};
    const measure = async (name: string, times: number, fn: (i: number) => Promise<unknown>) => {
      const ms: number[] = [];
      for (let i = 0; i < times; i++) {
        const start = performance.now();
        await fn(i);
        ms.push(performance.now() - start);
      }
      ms.sort((a, b) => a - b);
      const p = (q: number) => ms[Math.min(ms.length - 1, Math.floor(q * ms.length))].toFixed(1);
      out[name] = `n=${times} p50=${p(0.5)}ms p95=${p(0.95)}ms`;
    };

    for (const { ws } of spaces) {
      await measure(`carga ${ws.slice(0, 4)}`, 1, async () => {
        const stage = (await pg.query<{ id: string }>("insert into funnel_stages (workspace_id,name,kind,position) values ($1,'Novo','open',1) returning id", [ws])).rows[0].id;
        await pg.query("insert into companies (workspace_id,name) select $1, 'Empresa ' || g from generate_series(1,$2::int) g", [ws, N]);
        await pg.query(`insert into opportunities (workspace_id,company_id,stage_id,title,signal_reason,score)
          select workspace_id,id,$2,name,'volume',(random()*100)::int from companies where workspace_id=$1`, [ws, stage]);
        await pg.query("insert into jobs (workspace_id,kind,dedupe_key) select $1::uuid,'volume',$3 || g from generate_series(1,$2::int) g", [ws, N, ws]);
        await pg.query("insert into webhook_events (provider,dedupe_key,workspace_id,payload,received_at) select 'whatsapp',$3 || g,$1::uuid,'{\"a\":1}', '2020-01-01' from generate_series(1,$2::int) g", [ws, N, ws]);
      });
    }
    await pg.exec("analyze");
    const ws = spaces[0].ws;
    await measure("funil: 50 por pontuação", 50, async () =>
      db.from("opportunities").select("id,title,score").eq("workspace_id", ws).order("score", { ascending: false }).limit(50));
    await measure("contagem de oportunidades", 50, async () =>
      db.from("opportunities").select("id", { count: "exact", head: true }).eq("workspace_id", ws));
    const claimed = new Set<string>();
    await measure("claim_jobs(1)", 500, async () => {
      const r = await db.rpc("claim_jobs", { batch: 1 });
      expect(r.error).toBeNull();
      for (const j of r.data as { id: string }[]) {
        expect(claimed.has(j.id), "job entregue duas vezes").toBe(false);
        claimed.add(j.id);
      }
    });
    await measure("prévia do expurgo de webhooks", 3, async () => {
      expect((await previewPurge(db, ws, { webhooks: 6 })).total).toBe(500);
    });
    console.log(JSON.stringify(out, null, 2), `jobs reivindicados sem repetição: ${claimed.size}`);
    expect(claimed.size).toBe(500);
  });
});
