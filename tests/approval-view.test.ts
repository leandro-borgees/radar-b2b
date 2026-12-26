/** Tela de aprovação em português: só o que está no dado; rejeição com motivo gravado. */
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import { describeApproval, loadLookups, NONE, type Lookups } from "@/modules/agents/approval-view";
import { rejectApproval, rejectionReasons } from "@/modules/agents/rejection";
import { requestApproval } from "@/modules/agents/approvals";
import { asUser, freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const empty: Lookups = { campaigns: new Map(), accounts: new Map(), briefs: new Map(), skills: new Map(), processes: new Map() };
const view = (action_kind: string, content: Record<string, unknown>, extra: Partial<Lookups> = {}, amount: number | null = null) =>
  describeApproval({ action_kind, subject: "x", content, amount_cents: amount }, { ...empty, ...extra });
const all = (v: ReturnType<typeof view>) => JSON.stringify(v);

describe("descrição em português", () => {
  it("verba de anúncio: alvo, antes e depois", () => {
    const v = view("ads.change", { campaignId: "c1", externalId: "77", connectionId: "a1", action: "set_budget",
      currentDailyBudgetCents: 2000, newDailyBudgetCents: 3500 },
    { campaigns: new Map([["c1", { name: "Canetas", channel: "instagram" }]]), accounts: new Map([["a1", "Conta Meta"]]) }, 3500);
    expect(v.what).toContain("Alterar a verba diária");
    expect(v.target).toContain("Canetas");
    expect(v.target).toContain("Conta Meta");
    expect(v.changes).toEqual([["Verba diária", "R$\u00a020,00", "R$\u00a035,00"]]);
    expect(v.reason).toBe(NONE);
  });

  it("reativação avisa que volta a gastar; estado anterior não informado", () => {
    const v = view("ads.change", { campaignId: "c1", action: "resume", currentDailyBudgetCents: 2000, newDailyBudgetCents: null });
    expect(v.risk).toContain("volta a gastar");
    expect(v.changes).toEqual([["Situação", NONE, "Ativa"]]);
    expect(v.target).toContain(NONE);
  });

  it("imagem paga sem custo conhecido; vídeo com estimativa; pedido anonimizado não quebra", () => {
    const image = view("media.generate", { briefId: "b", format: "1:1", model: "m", prompt: "Foto da caneta", size: "1024x1024" });
    expect(image.cost).toBe(NONE);
    expect(all(image)).toContain("Foto da caneta");
    expect(view("media.generate", { briefId: "b", format: "16:9", duration: 5, model: "m", prompt: "p", referenceUrl: null }).cost).toContain("estimativa");
    for (const kind of ["ads.change", "media.generate", "skill.publish", "process.step", "privacy.purge", "outro"]) {
      expect(() => view(kind, {})).not.toThrow();
    }
  });

  it("expurgo mostra quantidades e datas de corte, sem identificadores", () => {
    const v = view("privacy.purge", { cutoffs: { assistant: "2025-01-10T00:00:00Z" }, ids: { assistant: ["u1", "u2"] } });
    expect(all(v)).toContain("2 registro(s)");
    expect(all(v)).toContain("09/01/2025"); // no fuso de São Paulo
    expect(all(v)).not.toContain("u1");
    expect(v.risk).toContain("Não pode ser desfeito");
  });

  it("Skill: qualquer campo alterado aparece; sem diferença é dito", () => {
    const skill = (content: Record<string, unknown>) => view("skill.publish", { versionId: "v", contentHash: "h" }, { skills: new Map([["v", {
      number: 2, contentHash: "h", content, published: { number: 1, content: { name: "Orçar", outputs: [{ name: "total" }] } },
    }]]) });
    const changed = skill({ name: "Orçar", outputs: [{ name: "desconto" }] });
    expect(changed.changes).toEqual([["Saídas", "name: total", "name: desconto"]]);
    expect(all(skill({ name: "Orçar", outputs: [{ name: "total" }] }))).toContain("Nenhuma diferença");
  });

  it("Skill e processo avisam quando o conteúdo referido mudou", () => {
    const skill = view("skill.publish", { versionId: "v", contentHash: "h1" }, { skills: new Map([["v", { number: 2, contentHash: "h2", content: { name: "Orçar" }, published: null }]]) });
    expect(skill.warning).toContain("mudou");
    const step = view("process.step", { versionId: "v", publishedVersionId: "v", contentHash: "h", step: "ok", dryRun: false, before: [{ id: "t", summary: "Plano feito", output: null }] },
      { processes: new Map([["v", { contentHash: "h", content: { name: "Semana", steps: [{ key: "ok", title: "Aprovar" }, { key: "f", title: "Enviar", dependsOn: ["ok"] }] } }]]) });
    expect(all(step)).toContain("Plano feito");
    expect(all(step)).toContain("Enviar");
    expect(step.warning).toBeNull();
  });
});

let pg: PGlite, db: SupabaseClient;
beforeAll(async () => { pg = await freshDb(); db = pgClient(pg); });
const session = (user: string) => ({ rpc: (n: string, a: Record<string, unknown>) => asUser(pg, user, async () => await db.rpc(n, a)) }) as unknown as SupabaseClient;

describe("rejeição", () => {
  it("exige motivo, grava e não muda o hash", async () => {
    const { ws, user } = await seedWorkspace(pg, "rej");
    const id = await requestApproval(db, ws, { actionKind: "ads.change", subject: "c", title: "t", content: { campaignId: "nada" } });
    const { content_hash: hash } = (await pg.query<{ content_hash: string }>("select content_hash from approvals where id=$1", [id])).rows[0];
    const reject = (reason: string, correction = false) => rejectApproval(session(user), db, ws, user, { id, hash, reason, correction });
    expect(await reject("  ")).toContain("motivo");
    expect((await pg.query<{ status: string }>("select status from approvals where id=$1", [id])).rows[0].status).toBe("pending");
    expect(await reject("Verba alta demais", true)).toBeNull();
    expect(await reject("de novo")).toContain("Não foi possível");
    expect(await rejectionReasons(db, ws, [id])).toEqual(new Map([[id, { reason: "Verba alta demais", correction: true }]]));
    expect((await pg.query<{ status: string; content_hash: string }>("select status, content_hash from approvals where id=$1", [id])).rows[0])
      .toEqual({ status: "rejected", content_hash: hash });
    // Ids que não são UUID no conteúdo não derrubam a busca de nomes.
    await expect(loadLookups(db, ws, [{ action_kind: "ads.change", subject: "c", content: { campaignId: "nada" }, amount_cents: null }])).resolves.toBeTruthy();
  });
});
