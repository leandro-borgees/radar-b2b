import { describe, expect, it } from "vitest";
import type { Job } from "@/lib/jobs";
import { agents } from "@/modules/agents/core";
import { buildPlan, buildRisks, type PlanFacts } from "@/modules/agents/plan";
import type { AgentContext } from "@/modules/agents/types";
import { unansweredLeads } from "@/modules/crm/lead-alert";
import { holdIfPaused, isAutomatic } from "@/modules/maintenance/pause";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

describe("interrupção geral", () => {
  it("separa o que é automático do que uma pessoa pediu", () => {
    expect(isAutomatic({ kind: "whatsapp_sequence_step", payload: {} })).toBe(true);
    expect(isAutomatic({ kind: "signals.pncp", payload: {} })).toBe(true);
    expect(isAutomatic({ kind: "signals.pncp", payload: { run: "manual-1" } })).toBe(false);
    expect(isAutomatic({ kind: "ads.import", payload: { manual: true } })).toBe(false);
    expect(isAutomatic({ kind: "whatsapp_scheduled_send", payload: {} })).toBe(false);
  });

  it("adia o job sem gastar tentativa e libera quando a pausa sai", async () => {
    const pg = await freshDb();
    const { ws } = await seedWorkspace(pg, "alpha");
    const db = pgClient(pg);
    const { rows } = await pg.query<Job>(
      "insert into jobs (workspace_id, kind, status, attempts) values ($1,'ads.import','running',1) returning *", [ws]);
    expect(await holdIfPaused(db, rows[0])).toBe(false);
    await pg.query("insert into radar_settings (workspace_id, automations_paused) values ($1,true)", [ws]);
    expect(await holdIfPaused(db, rows[0])).toBe(true);
    const after = (await pg.query<{ status: string; attempts: number }>("select status, attempts from jobs")).rows[0];
    expect(after).toEqual({ status: "pending", attempts: 0 });
  });
});

describe("plano do diretor", () => {
  const facts: PlanFacts = { day: "2026-12-10", newSignals: 0, overdueFollowups: 0, openTasksDue: 0, classA: 0, unanswered: 0,
    pendingApprovals: 0, failedTasks: 0, waitingHuman: 0, failedSources: 0, slaOverdue: 2, adRecommendations: 1 };

  it("aponta atraso, anúncios e ritmo de verba", () => {
    expect(buildPlan(facts).map((p) => p.href)).toEqual(["/atendimento", "/anuncios/recomendacoes"]);
    expect(buildRisks(facts, { limitCents: 100_000, spentCents: 50_000 }).join(" ")).toContain("No ritmo atual");
    expect(buildRisks({ ...facts, slaOverdue: 0 }, { limitCents: 0, spentCents: null })).toEqual([]);
  });

  it("o agente diretor grava plano, verba e riscos a partir do banco", async () => {
    const pg = await freshDb();
    const { ws } = await seedWorkspace(pg, "beta");
    const db = pgClient(pg);
    const ctx = {
      db, workspaceId: ws, workspace: { id: ws, timezone: "America/Sao_Paulo" }, settings: null,
      tool: (_: string, fn: () => unknown) => fn(), ai: async () => ({ error: "sem chave" }),
    } as unknown as AgentContext;
    const result = await agents.find((a) => a.kind === "director.plan")!.run(ctx, {});
    expect(result.output).toMatchObject({ priorities: [], risks: [], budget: { limitCents: 0, spentCents: null } });
  });

  it("sem leads não há aviso", async () => {
    const pg = await freshDb();
    const { ws } = await seedWorkspace(pg, "alpha");
    expect(await unansweredLeads(pgClient(pg), ws, "America/Sao_Paulo")).toEqual({ waiting: 0, overdue: 0 });
  });
});
