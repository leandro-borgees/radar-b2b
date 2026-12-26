import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadBrand, restrictedTerms, saveBrand } from "@/modules/marketing/brand";
import { classify } from "@/modules/marketing/channels";
import { briefFromItem, createItem, loadItems } from "@/modules/marketing/editorial";
import { cancel, loadPublications, markPublished, PUBLISH_CHANNELS, publicationLabel, results, schedule, trackedUrl, type PublishChannel } from "@/modules/marketing/publications";
import { classifyFeedback, replyOptions, replyProblem, CATEGORIES, SENTIMENT } from "@/modules/reputation/rules";
import { addFeedback, approveReply, importCsv, loadFeedback, loadReplies, markReplyPublished, openTask, patterns, resolve, saveReply } from "@/modules/reputation/service";
import { anonymizeSubject, exportSubject } from "@/modules/privacy/service";
import { parseOrigin } from "@/modules/site/origin";
import { draftText, newVersion, setStatus } from "@/modules/studio/service";
import { freshDb, seedWorkspace } from "./db-harness";
import { pgClient } from "./pg-client";

describe("regras de feedback", () => {
  it("classifica como inferência e a nota pesa", () => {
    expect(classifyFeedback("Pedido atrasado, péssimo", 1)).toEqual({ category: "delay", sentiment: "negative", urgency: "high", confidence: "high" });
    expect(classifyFeedback("Adorei, ficou lindo", null)).toMatchObject({ category: "praise", sentiment: "positive", urgency: "low" });
    expect(classifyFeedback("Não gostei", null).sentiment).toBe("negative");
  });
  it("as opções prontas passam na própria conferência", () => {
    for (const category of Object.keys(CATEGORIES) as (keyof typeof CATEGORIES)[]) {
      for (const sentiment of Object.keys(SENTIMENT) as (keyof typeof SENTIMENT)[]) {
        for (const text of replyOptions({ category, sentiment }, "Geobrindes")) expect(replyProblem(text, "Maria"), text).toBeNull();
      }
    }
  });
  it.each(["Vamos fazer o reembolso", "Damos um desconto na próxima", "Resolvemos em até 2 dias", "Chame no (11) 91234-5678", "Maria Souza, desculpe", "Maria, desculpe"])(
    "recusa %s", (text) => expect(replyProblem(text, "Maria Souza")).not.toBeNull());
});

describe("canais e marca", () => {
  it("toda UTM agendável volta para um canal pelo mesmo caminho do site", () => {
    const channels = Object.keys(PUBLISH_CHANNELS).map((c) =>
      classify(parseOrigin(Object.fromEntries(new URL(trackedUrl("https://x.invalid", c as PublishChannel, "Tema", "p-1")).searchParams))));
    expect(channels).toEqual(["instagram_organic", "facebook_organic", "linkedin", "email", "content", "google_business_profile", "google_ads", "meta_ads"]);
  });
  it("termo proibido vale como palavra inteira", () => {
    const brand = { restrictions: ["arte"] } as never;
    expect(restrictedTerms("Faz parte do kit", brand)).toEqual([]);
    expect(restrictedTerms("A arte é sua", brand)).toHaveLength(1);
  });
});

describe("fluxo no banco", () => {
  let pg: PGlite, db: SupabaseClient, ws: string, user: string, contact: string, briefId: string, assetId: string;
  const one = async (sql: string, p: unknown[] = []) => (await pg.query<Record<string, string>>(sql, p)).rows[0];
  const today = "2026-12-26";
  const now = new Date("2026-12-26T12:00:00Z");
  const later = new Date("2027-01-10T12:00:00Z");
  const approve = async (id: string) => {
    expect(await setStatus(db, ws, id, "in_review")).toEqual({ ok: true });
    expect(await setStatus(db, ws, id, "approved")).toEqual({ ok: true });
  };

  beforeAll(async () => {
    pg = await freshDb();
    db = pgClient(pg);
    ({ ws, user } = await seedWorkspace(pg, "mkt"));
    contact = (await one("insert into contacts (workspace_id,name,email,source) values ($1,'Maria Souza','maria@cliente.invalid','teste') returning id", [ws])).id;
  }, 60_000);

  it("marca orienta a escrita e o termo proibido bloqueia", async () => {
    expect(await saveBrand(db, ws, user, { logo_url: "https://x.invalid/l.png", rights_note: "", colors: "", voice: "", audience: "", differentials: "", restrictions: "", channel_tones: "" }))
      .toHaveProperty("error");
    expect(await saveBrand(db, ws, user, { logo_url: "", rights_note: "", colors: "#112233", voice: "direta", audience: "RH", differentials: "", restrictions: "baratinho", channel_tones: "Instagram: leve" }))
      .toEqual({ ok: true });
    expect((await loadBrand(db, ws)).brand).toMatchObject({ restrictions: ["baratinho"], channel_tones: { instagram: "leve" } });
  });

  it("calendário gera um briefing só, e as peças passam por aprovação", async () => {
    const item = await createItem(db, ws, user, { day: "2027-03-01", theme: "Dia da Mulher", objective: "capture", segment: "RH", channel: "Instagram", product_id: null, calendar_event_id: null, owner_id: null });
    const id = (item as { id: string }).id;
    const first = await briefFromItem(db, ws, id);
    briefId = (first as { briefId: string }).briefId;
    expect(await briefFromItem(db, ws, id)).toEqual(first);
    expect((await loadItems(db, ws, today)).items[0]).toMatchObject({ day: "2027-03-01", status: "briefed", brief_id: briefId });
    let system = "";
    const made = await draftText(db, ws, briefId, "post", { write: async (s) => { system = s; return { body: "Um mimo baratinho", model: "m" }; } });
    expect(system).toContain("Tom neste canal: leve");
    expect(made.source).toBe("rules");
    assetId = made.id;
    const bad = await newVersion(db, ws, assetId, "Brinde baratinho para a equipe");
    expect(bad.flags.map((f) => f.code)).toContain("brand");
    await setStatus(db, ws, bad.id, "in_review");
    expect(await setStatus(db, ws, bad.id, "in_review")).toHaveProperty("error");
  });

  it("só peça aprovada é agendada; cancelar vence o horário; UTM chega ao pedido", async () => {
    const input = { assetId, channel: "instagram", at: new Date("2027-01-05T12:00:00Z"), url: "https://loja.invalid/pagina" };
    expect(await schedule(db, ws, user, input, now)).toHaveProperty("error");
    await approve(assetId);
    const a = (await schedule(db, ws, user, input, now)) as { id: string };
    expect(await schedule(db, ws, user, input, now)).toHaveProperty("error");
    expect(await cancel(db, ws, a.id, "mudou a pauta")).toEqual({ ok: true });
    expect(await markPublished(db, ws, user, a.id, "https://instagram.invalid/p/1", later)).toHaveProperty("error");

    const b = (await schedule(db, ws, user, input, now)) as { id: string };
    const pub = (await loadPublications(db, ws)).rows.find((p) => p.id === b.id)!;
    expect(publicationLabel(pub, later)).toBe("Aguardando publicação manual");
    const origin = Object.fromEntries(new URL(pub.tracked_url!).searchParams);
    expect(origin.utm_content).toBe(pub.code);
    expect(classify(origin)).toBe("instagram_organic");
    expect(await markPublished(db, ws, user, b.id, "https://instagram.invalid/p/1", later)).toEqual({ ok: true });

    expect((await results(db, ws, [pub])).get(pub.id)).toEqual({ leads: 0, opportunities: 0, orders: 0, revenueCents: 0 });
    const stage = await one("select id from funnel_stages where workspace_id=$1 and kind='won' limit 1", [ws])
      ?? await one("insert into funnel_stages (workspace_id,name,position,kind) values ($1,'Ganho',99,'won') returning id", [ws]);
    const opp = await one("insert into opportunities (workspace_id,title,stage_id,won_at,signal_reason) values ($1,'Pedido',$2,now(),'teste') returning id", [ws, stage.id]);
    await pg.query("insert into quote_requests (workspace_id,name,phone,opportunity_id,origin,idempotency_key,protocol) values ($1,'M','+5511912345678',$2,$3,'k1','P1')", [ws, opp.id, JSON.stringify(origin)]);
    expect((await results(db, ws, [pub])).get(pub.id)).toMatchObject({ leads: 1, opportunities: 1, orders: 1 });
    expect((await results(db, ws, [{ ...pub, tracked_url: null }])).get(pub.id)).toBeNull();
  });

  it("importa CSV sem duplicar, vincula só por identificador e acusa linha ruim", async () => {
    const csv = "Data;Nota;Cliente;Texto;Email\n10/12/2026;1;Maria Souza;Pedido atrasado;maria@cliente.invalid\n11/12/2026;9;X;ruim;\n12/12/2026;;Maria Souza;Demorou muito;\n";
    expect(await importCsv(db, ws, user, "google_business", csv, today)).toMatchObject({ added: 2, duplicates: 0, errors: [expect.stringContaining("Linha 3")] });
    expect(await importCsv(db, ws, user, "google_business", csv, today)).toMatchObject({ added: 0, duplicates: 2 });
    expect(await importCsv(db, ws, user, "raspagem", csv, today)).toHaveProperty("error");
    const linked = await one("select contact_id from feedback_items where workspace_id=$1 and rating=1", [ws]);
    expect(linked.contact_id).toBe(contact);
    expect((await one("select count(*)::int as n from feedback_items where workspace_id=$1 and contact_id is null", [ws])).n).toBe(1);
  });

  it("resposta: editar derruba a aprovação; tarefa com SLA fecha na resolução", async () => {
    const made = await addFeedback(db, ws, user, { source: "email", received_on: "2026-12-20", body: "Produto quebrado, reclamação" }, "manual", today);
    const id = (made as { id: string }).id;
    const reply = (await saveReply(db, ws, user, id, "Lamentamos, vamos apurar.")) as { id: string };
    expect(await markReplyPublished(db, ws, user, reply.id, "")).toHaveProperty("error");
    expect(await approveReply(db, ws, user, reply.id)).toEqual({ ok: true });
    await saveReply(db, ws, user, id, "Vamos fazer o estorno.", reply.id);
    expect((await loadReplies(db, ws, id))[0].status).toBe("draft");
    expect(await markReplyPublished(db, ws, user, reply.id, "")).toHaveProperty("error");
    expect(await approveReply(db, ws, user, reply.id)).toHaveProperty("error");
    await saveReply(db, ws, user, id, "Lamentamos, vamos apurar em privado.", reply.id);
    await approveReply(db, ws, user, reply.id);
    expect(await markReplyPublished(db, ws, user, reply.id, "https://g.invalid/r")).toEqual({ ok: true });

    expect(await openTask(db, ws, id, user, now)).toEqual({ ok: true });
    expect(await openTask(db, ws, id, user, later)).toEqual({ ok: true });
    const task = await one("select count(*)::int as n, max(due_at)::text as due from tasks where workspace_id=$1 and dedupe_key=$2", [ws, `feedback:${id}`]);
    expect(task.n).toBe(1);
    expect(task.due).toContain("2026-12-29");
    expect(await resolve(db, ws, id, "", "")).toHaveProperty("error");
    expect(await resolve(db, ws, id, "Peça trocada", "Conferir lote")).toEqual({ ok: true });
    expect((await one("select done_at from tasks where workspace_id=$1 and dedupe_key=$2", [ws, `feedback:${id}`])).done_at).not.toBeNull();
    expect((await loadFeedback(db, ws, id))?.status).toBe("resolved");
    expect(await patterns(db, ws, today)).toEqual([]);
  });

  it("outra operação não alcança os registros", async () => {
    const other = await seedWorkspace(pg, "outra");
    const id = (await one("select id from feedback_items where workspace_id=$1 limit 1", [ws])).id;
    expect(await loadFeedback(db, other.ws, id)).toBeNull();
    expect(await openTask(db, other.ws, id, null)).toHaveProperty("error");
    expect(await schedule(db, other.ws, other.user, { assetId, channel: "instagram", at: new Date("2027-02-01") }, now)).toHaveProperty("error");
  });

  it("anonimizar alcança o feedback vinculado e o sem vínculo, sem permitir reimportar", async () => {
    const lower = (await addFeedback(db, ws, user, { source: "phone", received_on: "2026-12-01", author: "maria souza", body: "Ligou sobre a entrega" }, "manual", today)) as { id: string };
    const third = (await addFeedback(db, ws, user, { source: "email", received_on: "2026-12-02", author: "Carlos", body: "A Maria Souza do RH reclamou" }, "manual", today)) as { id: string };
    const bruno = (await one("insert into contacts (workspace_id,name,email,source) values ($1,'Bruno Lima','bruno@cliente.invalid','teste') returning id", [ws])).id;
    const opp = (await one("select id from opportunities where workspace_id=$1 limit 1", [ws])).id;
    await pg.query("update opportunities set contact_id=$1 where id=$2", [contact, opp]);
    // E-mail de um e pedido de outro: o pedido não é vinculado.
    const mixed = (await addFeedback(db, ws, user, { source: "email", received_on: "2026-12-03", body: "Tudo certo", email: "bruno@cliente.invalid", order_id: opp }, "manual", today)) as { id: string };
    expect((await loadFeedback(db, ws, mixed.id))).toMatchObject({ contact_id: bruno, opportunity_id: null });
    await pg.query("update feedback_items set opportunity_id=$1 where id=$2", [opp, mixed.id]);
    const data = await exportSubject(db, ws, contact) as unknown as { feedback: unknown[] };
    expect(data.feedback).toHaveLength(3);
    await anonymizeSubject(db, ws, contact);
    const left = await one("select count(*)::int as n from feedback_items where workspace_id=$1 and (author_label='Maria Souza' or contact_id=$2)", [ws, contact]);
    expect(left.n).toBe(0);
    expect((await loadFeedback(db, ws, lower.id))?.body).toBe("[removido]");
    expect((await loadFeedback(db, ws, third.id))?.body).toBe("A Titular anonimizado do RH reclamou");
    expect((await loadFeedback(db, ws, mixed.id))).toMatchObject({ body: "Tudo certo", contact_id: bruno });
    const csv = "Data;Nota;Cliente;Texto\n12/12/2026;;Maria Souza;Demorou muito\n";
    expect(await importCsv(db, ws, user, "google_business", csv, today)).toMatchObject({ added: 0, duplicates: 1 });
  });

  it("sem a 0040 o estúdio segue funcionando", async () => {
    await pg.exec("drop table social_deliveries, feedback_testimonials, feedback_replies, feedback_items, piece_publications, editorial_items, brand_profiles");
    expect((await draftText(db, ws, briefId, "email")).flags).toEqual([]);
    expect((await loadPublications(db, ws)).available).toBe(false);
    expect((await loadItems(db, ws, today)).available).toBe(false);
  });
});
