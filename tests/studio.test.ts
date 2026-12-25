import { beforeAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { Job } from "@/lib/jobs";
import { imageConfig, requestImage, runImageJob, sizeFor, generateImage, type ImageDeps } from "@/modules/studio/image";
import { template, TEXT_KINDS, verify, type Facts } from "@/modules/studio/rules";
import { draftText, markExported, newVersion, pieceMetrics, setStatus } from "@/modules/studio/service";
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
});
