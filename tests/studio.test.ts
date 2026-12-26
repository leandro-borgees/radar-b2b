import { beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { Job } from "@/lib/jobs";
import { imageConfig, requestImage, runImageJob, sizeFor, generateImage, type ImageDeps } from "@/modules/studio/image";
import { template, TEXT_KINDS, verify, type Facts } from "@/modules/studio/rules";
import { draftText, markExported, newVersion, pieceMetrics, setStatus } from "@/modules/studio/service";
import { createVideoTask, downloadVideo, requestVideo, runVideoJob, videoConfig, VideoRefused, type VideoDeps, type VideoTask } from "@/modules/studio/video";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

const facts: Facts = {
  productId: "p", name: "Caneca Térmica", description: "Caneca de inox com tampa.", material: "Inox", code: "CT1",
  variants: ["Preta"], engraving: ["laser"], minQuantity: 30, available: true,
  priceTiers: [{ min_quantity: 30, unit_price_cents: 4590 }], leadDays: [15], conditions: null,
};
const brief = { objective: "Gerar pedidos", audience: "RH de empresas", occasion: "Dia do Cliente", channel: "Instagram" };

describe("verificação de afirmações", () => {
  it("aceita o que está no cadastro", () => {
    expect(verify("Caneca de inox a R$ 45,90, mínimo de 30 unidades, em 15 dias úteis.", facts)).toEqual([]);
  });
  it.each([
    ["Só R$ 19,90", "price"], ["Temos em estoque", "stock"], ["Produto certificado pelo Inmetro", "certification"],
    ["Garantia de 1 ano", "warranty"], ["Nossos clientes amam", "testimonial"], ["Aumente suas vendas", "result"],
    ["Entrega em 3 dias", "deadline"], ["20% off", "discount"], ["A partir de 5 unidades", "quantity"],
  ])("sinaliza %s", (text, code) => expect(verify(text, facts).map((f) => f.code)).toContain(code));
  it("modelos por regras não criam afirmações novas", () => {
    for (const kind of TEXT_KINDS) expect(verify(template(kind, brief, facts), facts), kind).toEqual([]);
  });
});

describe("imagem", () => {
  it("fica pendente sem configuração e usa tamanhos aceitos", () => {
    expect(imageConfig({}).missing).toEqual(["OPENAI_API_KEY", "OPENAI_IMAGE_MODEL", "ALLOW_LIVE_MEDIA=true"]);
    expect(sizeFor("gpt-image-2.6-flare", "9:16")).toBe("1008x1792");
    expect(sizeFor("outro-modelo", "4:5")).toBeNull();
  });
  it("chama o endpoint de imagens e lê b64_json", async () => {
    const fetcher = vi.fn(async () => Response.json({ data: [{ b64_json: "aGk=" }] }));
    const out = await generateImage("k", { briefId: "b", format: "1:1", size: "1024x1024", model: "m", prompt: "x" }, fetcher as never);
    expect(fetcher.mock.calls[0]).toContain("https://api.openai.com/v1/images/generations");
    expect(out.bytes.length).toBe(2);
  });
});

describe("fluxo no banco", () => {
  let pg: PGlite, ws: string, user: string, briefId: string;
  const env = { OPENAI_API_KEY: "teste", OPENAI_IMAGE_MODEL: "gpt-image-2.6-flare", ALLOW_LIVE_MEDIA: "true", STUDIO_IMAGE_DAILY_LIMIT: "5" };
  const one = async (sql: string, p: unknown[] = []) => (await pg.query<Record<string, string>>(sql, p)).rows[0];
  beforeAll(async () => {
    pg = await freshDb();
    ({ ws, user } = await seedWorkspace(pg, "estudio"));
    const product = await one("insert into products (workspace_id,name,slug,material) values ($1,'Caneca','caneca','Inox') returning id", [ws]);
    briefId = (await one("insert into creative_briefs (workspace_id,name,objective,audience,channel,product_id) values ($1,'Teste','obj','RH','email',$2) returning id", [ws, product.id])).id;
  }, 60_000);

  it("rascunho, versão, revisão, aprovação e exportação", async () => {
    const db = pgClient(pg);
    const made = await draftText(db, ws, briefId, "partner", { write: async () => ({ body: "Apenas R$ 1,00", model: "m" }) });
    expect(made).toMatchObject({ source: "rules", flags: [] });
    expect((await one("select kind, source from creative_assets where id=$1", [made.id]))).toMatchObject({ kind: "catalog", source: "rules" });
    expect(await markExported(db, ws, made.id)).toHaveProperty("error");
    const bad = await newVersion(db, ws, made.id, "Com garantia vitalícia");
    expect(await setStatus(db, ws, bad.id, "in_review")).toHaveProperty("error");
    expect(await setStatus(db, ws, made.id, "in_review")).toEqual({ ok: true });
    expect(await setStatus(db, ws, made.id, "approved")).toEqual({ ok: true });
    expect(await markExported(db, ws, made.id)).toHaveProperty("asset");
    expect(await pieceMetrics(db, ws, made.id)).toBeNull();
  });

  it("imagem só com aprovação, uma única chamada paga e limite diário", async () => {
    const db = pgClient(pg);
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);
    const generate = vi.fn(async () => ({ bytes: png, usage: null }));
    const deps: ImageDeps = { env, generate, upload: async () => ({ error: null }) };
    const req = await requestImage(db, ws, briefId, "4:5", env);
    const approvalId = (req as { id: string }).id;
    const job = async () => {
      const row = await one("insert into jobs (workspace_id,kind,status) values ($1,'studio.image','running') returning id", [ws]);
      return { id: row.id, workspace_id: ws, kind: "studio.image", payload: { approvalId }, attempts: 1, max_attempts: 5 } as Job;
    };
    const first = await job();
    await runImageJob(db, first, deps);
    expect(generate).not.toHaveBeenCalled();
    expect((await one("select status from jobs where id=$1", [first.id])).status).toBe("failed");

    await pg.query("update approvals set status='approved', decided_by=$2 where id=$1", [approvalId, user]);
    await runImageJob(db, await job(), deps);
    await runImageJob(db, await job(), deps);
    expect(generate).toHaveBeenCalledTimes(1);
    expect((await one("select count(*)::text n from creative_assets where kind='image' and is_simulation", [])).n).toBe("1");

    const next = (await requestImage(db, ws, briefId, "1:1", env)) as { id: string };
    await pg.query("update approvals set status='approved' where id=$1", [next.id]);
    const blocked = await job();
    await runImageJob(db, { ...blocked, payload: { approvalId: next.id } }, { ...deps, env: { ...env, STUDIO_IMAGE_DAILY_LIMIT: "1" } });
    expect(generate).toHaveBeenCalledTimes(1);
    expect((await one("select status from approvals where id=$1", [next.id])).status).toBe("approved");
  });

  it("vídeo: aprovação, um único pedido pago, polling, Storage e custo do provedor", async () => {
    const env = { VIDEO_PROVIDER: "runway", RUNWAYML_API_SECRET: "teste", ALLOW_LIVE_MEDIA: "true", STUDIO_VIDEO_DAILY_LIMIT: "5" };
    const base = pgClient(pg);
    let types = ["image/png"];
    const db = Object.assign(base, {
      storage: { getBucket: async () => ({ data: { allowed_mime_types: types }, error: null }) },
    }) as typeof base;
    const ask = () => requestVideo(db, ws, briefId, { format: "9:16", duration: 5, usePhoto: false }, env);
    expect((await ask() as { error: string }).error).toContain("video/mp4");
    types = ["video/mp4"];
    const approve = async () => {
      const { id } = await ask() as { id: string };
      await pg.query("update approvals set status='approved', decided_by=$2 where id=$1", [id, user]);
      return id;
    };
    const job = async (approvalId: string, poll = 0) => {
      const row = await one("insert into jobs (workspace_id,kind,status) values ($1,'studio.video','running') returning id", [ws]);
      return { id: row.id, workspace_id: ws, kind: "studio.video", payload: { approvalId, poll }, attempts: 1, max_attempts: 5 } as Job;
    };
    let task: VideoTask = { status: "RUNNING" };
    let uploadError: { message: string } | null = null;
    const deps: VideoDeps = {
      env, bucketProblem: async () => null, create: vi.fn(async () => "t1"), task: vi.fn(async () => task),
      download: vi.fn(async () => new Uint8Array([0, 0, 0, 0, 0x66, 0x74, 0x79, 0x70])), upload: vi.fn(async () => ({ error: uploadError })),
    };
    const asset = async (approvalId: string) => one(
      "select storage_path, cost_micros::text, refs->'video'->>'state' state, id from creative_assets where refs->>'approvalId'=$1", [approvalId]);

    const first = await approve();
    await runVideoJob(db, await job(first), deps);
    expect(await asset(first)).toMatchObject({ state: "running", storage_path: null });
    expect(await setStatus(db, ws, (await asset(first)).id, "in_review")).toHaveProperty("error");
    await runVideoJob(db, await job(first), deps);
    task = { status: "SUCCEEDED", output: ["https://exemplo.invalid/v.mp4"], cost: { credits: 60 } };
    uploadError = { message: "cheio" };
    await expect(runVideoJob(db, await job(first), deps)).rejects.toThrow("não armazenado");
    uploadError = null;
    await runVideoJob(db, await job(first), deps);
    await runVideoJob(db, await job(first), deps);
    expect(deps.create).toHaveBeenCalledTimes(1);
    expect(await asset(first)).toMatchObject({ state: "done", cost_micros: "600000" });
    expect((await asset(first)).storage_path).toContain(".mp4");

    // Sem custo informado: null, nunca zero.
    task = { status: "SUCCEEDED", output: ["https://exemplo.invalid/v.mp4"] };
    const second = await approve();
    await runVideoJob(db, await job(second), deps);
    await runVideoJob(db, await job(second), deps);
    expect(await asset(second)).toMatchObject({ state: "done", cost_micros: null });

    // Resposta incerta não é reenviada; recusa não vira "desconhecido".
    for (const [error, state] of [[new Error("tempo esgotado"), "unknown"], [new VideoRefused("HTTP 400"), "failed"]] as const) {
      const id = await approve();
      const create = vi.fn(async () => { throw error; });
      await runVideoJob(db, await job(id), { ...deps, create });
      await runVideoJob(db, await job(id), { ...deps, create });
      expect(create).toHaveBeenCalledTimes(1);
      expect((await asset(id)).state).toBe(state);
    }
  });
});

describe("vídeo por HTTP", () => {
  it("fica desligado sem provedor e chave", () =>
    expect(videoConfig({}).missing).toEqual(["VIDEO_PROVIDER=runway", "RUNWAYML_API_SECRET", "ALLOW_LIVE_MEDIA=true"]));
  it("pede text_to_video ou image_to_video com a versão da API", async () => {
    const f = vi.fn(async () => Response.json({ id: "t9" }));
    const c = { briefId: "b", format: "9:16" as const, duration: 5, model: "gen4.5" as const, prompt: "x", referenceUrl: null };
    expect(await createVideoTask("k", c, f as never)).toBe("t9");
    await createVideoTask("k", { ...c, format: "1:1", referenceUrl: "https://exemplo.invalid/a.png" }, f as never);
    const calls = f.mock.calls as unknown as [string, RequestInit][];
    expect(calls.map((x) => x[0].split("/v1/")[1])).toEqual(["text_to_video", "image_to_video"]);
    expect(calls[0][1].headers).toMatchObject({ "X-Runway-Version": "2024-11-06" });
    expect(JSON.parse(String(calls[1][1].body))).toMatchObject({ ratio: "960:960", promptImage: [{ position: "first" }] });
  });
  it("recusa download que não é MP4", async () => {
    await expect(downloadVideo("https://exemplo.invalid/v", (async () => new Response("<html>")) as never)).rejects.toThrow("MP4");
    await expect(downloadVideo("http://exemplo.invalid/v")).rejects.toThrow("inválido");
  });
});
