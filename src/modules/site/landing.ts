/**
 * Páginas de campanha (R3-05): versões, o que o público vê e a medição. landing_pages continua sendo
 * o que está no ar; sem a migração 0038 tudo aqui degrada para o comportamento anterior.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { checkContent } from "@/modules/quality/rules";
import { chunks, fetchAll } from "@/modules/reports/fetch";
import { isOrder } from "@/modules/reports/metrics";
import { loadOpportunities, loadSales, missingTable } from "@/modules/reports/sales";
import { allocate, conclude, validVisitor, type Arm } from "./variant";

const text = (max: number) => z.string().trim().max(max).default("");
const customField = z.object({
  key: z.string().max(80), label: z.string().trim().min(1).max(80), type: z.enum(["text", "number", "select"]),
  required: z.boolean(), options: z.array(z.string().max(80)).max(30),
});
const mode = z.enum(["optional", "required", "hidden"]).default("optional");
/** Nome e WhatsApp são o mínimo e sempre aparecem. Documento e anexo nunca são obrigatórios. */
const optionalOnly = z.enum(["optional", "hidden"]).default("optional");
const formSchema = z.object({
  company: mode, quantity: mode, city: mode, needed_by: mode, description: mode, document: optionalOnly, attachment: optionalOnly,
  custom: z.array(customField).max(8, "No máximo 8 campos próprios.").default([]),
}).prefault({});
export type FormConfig = z.infer<typeof formSchema>;
export const FORM_FIELDS = { company: "Empresa", quantity: "Quantidade", city: "Cidade ou CEP", needed_by: "Prazo",
  description: "O que você precisa", document: "CPF ou CNPJ", attachment: "Anexo" } as const;
export const contentSchema = z.object({
  title: z.string().trim().min(3, "Informe o título.").max(160),
  body: text(6000), category_id: text(40), cta: text(60), seo_title: text(70), seo_description: text(170),
  /** Produtos escolhidos um a um; quando há, valem no lugar da categoria. */
  product_ids: z.array(z.uuid()).max(24, "No máximo 24 produtos.").default([]),
  /** Kit apresentado na página. Faz parte da versão: trocar exige nova aprovação. */
  kit_id: z.union([z.literal(""), z.uuid()]).default(""),
  /** Outros kits para comparar lado a lado na página. */
  compare_kit_ids: z.array(z.uuid()).max(2, "Compare com no máximo 2 kits.").default([]),
  form: formSchema,
  /** Só os ids: o texto é lido na hora, então revogar o consentimento tira do ar. */
  testimonial_ids: z.array(z.uuid()).max(6, "No máximo 6 depoimentos.").default([]),
  /** Briefing interno: não aparece na página. */
  objective: text(300), audience: text(200), keyword: text(120), region: text(120), offer: text(300),
  event_date: z.union([z.literal(""), z.iso.date("Data do evento inválida.")]).default(""),
  photos: z.array(z.object({ path: z.string().max(300), alt: z.string().trim().min(3, "Descreva a foto (texto alternativo).").max(160) }))
    .max(8, "No máximo 8 fotos.").default([]),
  blocks: z.array(z.object({ heading: z.string().trim().min(1, "O bloco precisa de um título.").max(120), body: z.string().trim().max(2000).default("") }))
    .max(8, "No máximo 8 blocos.").default([]),
});
export type Content = z.infer<typeof contentSchema>;

type PageRow = { id: string; slug: string; title: string; body: string | null; category_id: string | null; published: boolean;
  extras?: Partial<Content> | null; published_version_id?: string | null };
export type Version = { id: string; number: number; content: Content; created_at: string };
export type Experiment = { id: string; page_id: string; hypothesis: string; version_a: string; version_b: string; split_b: number;
  min_sample: number; min_days: number; max_days: number; status: "running" | "stopped" | "interrupted"; started_at: string; ended_at: string | null };

type Result = { error: { message: string; code?: string } | null };
function must<T extends Result>(r: T) {
  if (r.error) throw new Error(r.error.message);
  return r;
}

const EMPTY = { title: "", body: "", category_id: "", cta: "", seo_title: "", seo_description: "", audience: "", keyword: "", kit_id: "",
  region: "", offer: "", event_date: "", photos: [], blocks: [], objective: "", product_ids: [], testimonial_ids: [], compare_kit_ids: [] } as const;
/** Versões antigas não têm os campos novos; o JSON pode ter sido gravado direto pela API. */
export function normalize(c: Partial<Content> | null | undefined): Content {
  const merged = { ...EMPTY, ...c } as unknown as Content;
  const form = formSchema.safeParse(merged.form);
  return { ...merged, photos: Array.isArray(merged.photos) ? merged.photos : [], blocks: Array.isArray(merged.blocks) ? merged.blocks : [],
    kit_id: z.uuid().safeParse(merged.kit_id).success ? merged.kit_id : "",
    compare_kit_ids: Array.isArray(merged.compare_kit_ids) ? merged.compare_kit_ids.filter((id) => z.uuid().safeParse(id).success).slice(0, 2) : [],
    product_ids: Array.isArray(merged.product_ids) ? merged.product_ids.filter((id) => z.uuid().safeParse(id).success) : [],
    testimonial_ids: Array.isArray(merged.testimonial_ids) ? merged.testimonial_ids.filter((id) => z.uuid().safeParse(id).success) : [],
    form: form.success ? form.data : formSchema.parse({}) };
}
/** Foto da própria página: pasta da operação e da página, nome gerado pelo servidor. */
export const photoFolder = (ws: string, pageId: string) => `${ws}/landing/${pageId}/`;
export const ownPhoto = (ws: string, pageId: string, path: unknown) =>
  typeof path === "string" && path.startsWith(photoFolder(ws, pageId)) && /^[0-9a-f-]+\.(png|jpg|webp)$/.test(path.slice(photoFolder(ws, pageId).length));
const onlyOwn = (ws: string, pageId: string, c: Content): Content => ({ ...c, photos: c.photos.filter((p) => ownPhoto(ws, pageId, p?.path)) });

/** O que já está no ar não é revalidado: um título curto ou texto longo antigo não pode derrubar a página. */
export const contentOf = (p: PageRow): Content =>
  normalize({ ...p.extras, title: p.title, body: p.body ?? "", category_id: p.category_id ?? "" });

/** null = migração 0038 não aplicada. */
export async function listVersions(db: SupabaseClient, ws: string, pageId: string): Promise<Version[] | null> {
  const r = await db.from("landing_page_versions").select("id,number,content,created_at")
    .eq("workspace_id", ws).eq("page_id", pageId).order("number", { ascending: false }).limit(50);
  if (r.error && missingTable(r.error)) return null;
  must(r);
  return ((r.data ?? []) as Version[]).map((v) => ({ ...v, content: normalize(v.content) }));
}

async function versionById(db: SupabaseClient, ws: string, pageId: string, id: string): Promise<Version | null> {
  const r = await db.from("landing_page_versions").select("id,number,content,created_at")
    .eq("workspace_id", ws).eq("page_id", pageId).eq("id", id).maybeSingle();
  if (r.error && missingTable(r.error)) return null;
  const v = must(r).data as Version | null;
  return v && { ...v, content: normalize(v.content) };
}

async function addVersion(db: SupabaseClient, ws: string, pageId: string, number: number, content: Content) {
  const r = must(await db.from("landing_page_versions").insert({ workspace_id: ws, page_id: pageId, number, content }).select("id").single());
  return (r.data as { id: string }).id;
}

/** Rascunho novo; o que está no ar não muda. null = sem versões (migração ausente). */
export async function saveDraft(db: SupabaseClient, ws: string, page: PageRow, input: unknown): Promise<string | null> {
  const versions = await listVersions(db, ws, page.id);
  if (!versions) return null;
  const parsed = contentSchema.safeParse(input);
  if (!parsed.success) throw new Error(parsed.error.issues[0].message);
  const content = parsed.data;
  if (content.photos.some((p) => !ownPhoto(ws, page.id, p.path))) throw new Error("Foto inválida: envie o arquivo por esta página.");
  let last = versions[0]?.number ?? 0;
  // Página publicada antes das versões: guarda o que está no ar para poder voltar.
  if (!last && page.published) await addVersion(db, ws, page.id, ++last, contentOf(page));
  return addVersion(db, ws, page.id, last + 1, content);
}

/** Problemas do texto antes de publicar. `hard` impede; os demais são aviso para quem aprova. */
export function contentWarnings(c: Content) {
  return checkContent([c.title, c.body, c.cta, c.seo_title, c.seo_description,
    ...(c.blocks ?? []).flatMap((b) => [b.heading, b.body]), ...(c.form?.custom ?? []).flatMap((f) => [f.label, ...f.options]), ...(c.photos ?? []).map((p) => p.alt)].join("\n"), { origin: "human" });
}

/** Ids das versões aprovadas. null = migração 0055 não aplicada (publica sem a etapa). */
export async function approvedVersions(db: SupabaseClient, ws: string, pageId: string): Promise<Set<string> | null> {
  const r = await db.from("landing_approvals").select("version_id").eq("workspace_id", ws).eq("page_id", pageId).limit(1000);
  if (r.error && missingTable(r.error)) return null;
  return new Set(((must(r).data ?? []) as { version_id: string }[]).map((a) => a.version_id));
}

/** Só proprietário e gestor comercial (o RLS também exige). Aprovar de novo não muda nada. */
export async function approveVersion(db: SupabaseClient, ws: string, pageId: string, versionId: string, userId: string) {
  const version = await versionById(db, ws, pageId, versionId);
  if (!version) throw new Error("Versão não encontrada.");
  const hard = contentWarnings(version.content).find((f) => f.severity === "hard");
  if (hard) throw new Error(`O texto não pode ser aprovado: ${hard.fix}`);
  const r = await db.from("landing_approvals").insert({ workspace_id: ws, page_id: pageId, version_id: versionId, approved_by: userId });
  if (r.error && missingTable(r.error)) throw new Error("Aplique a migração 0055 para usar a aprovação.");
  if (r.error?.code !== "23505") must(r);
}

export async function publish(db: SupabaseClient, ws: string, pageId: string, versionId: string) {
  const version = await versionById(db, ws, pageId, versionId);
  if (!version) throw new Error("Versão não encontrada.");
  const hard = contentWarnings(version.content).find((f) => f.severity === "hard");
  if (hard) throw new Error(`O texto não pode ser publicado: ${hard.fix}`);
  must(await db.rpc("publish_landing_version", { p_ws: ws, p_page: pageId, p_version: versionId }));
}

export async function unpublish(db: SupabaseClient, ws: string, pageId: string) {
  must(await db.rpc("unpublish_landing", { p_ws: ws, p_page: pageId }));
}

export async function experimentsOf(db: SupabaseClient, ws: string, pageId: string): Promise<Experiment[]> {
  const r = await db.from("landing_experiments").select("*").eq("workspace_id", ws).eq("page_id", pageId)
    .order("started_at", { ascending: false }).limit(20);
  if (r.error && missingTable(r.error)) return [];
  must(r);
  return (r.data ?? []) as Experiment[];
}

export async function startExperiment(db: SupabaseClient, ws: string, pageId: string, o: {
  versionB: string; hypothesis: string; minSample: number; minDays: number; maxDays: number;
}) {
  const page = must(await db.from("landing_pages").select("published,published_version_id").eq("workspace_id", ws).eq("id", pageId).single())
    .data as { published: boolean; published_version_id: string | null };
  if (!page.published || !page.published_version_id) throw new Error("Publique uma versão antes de testar outra contra ela.");
  const b = await versionById(db, ws, pageId, o.versionB);
  if (!b || b.id === page.published_version_id) throw new Error("Escolha uma versão diferente da publicada.");
  if (contentWarnings(b.content).some((f) => f.severity === "hard")) throw new Error("A variante B tem texto que não pode ir ao ar.");
  if (o.hypothesis.trim().length < 10 || o.minSample < 50 || o.minDays < 1 || o.maxDays < o.minDays)
    throw new Error("Informe a hipótese, ao menos 50 visitantes por variante e uma janela válida.");
  const r = await db.from("landing_experiments").insert({
    workspace_id: ws, page_id: pageId, hypothesis: o.hypothesis.trim(), version_a: page.published_version_id, version_b: b.id,
    min_sample: o.minSample, min_days: o.minDays, max_days: o.maxDays,
  });
  if (r.error?.code === "23505") throw new Error("Já há um teste em andamento nesta página.");
  must(r);
}

export async function stopExperiment(db: SupabaseClient, ws: string, id: string) {
  must(await db.from("landing_experiments").update({ status: "stopped", ended_at: new Date().toISOString() })
    .eq("workspace_id", ws).eq("id", id).eq("status", "running"));
}

/** Teste que está dividindo o tráfego agora. Passado o prazo máximo, todos voltam a ver a publicada. */
async function activeExperiment(db: SupabaseClient, ws: string, pageId: string, now = new Date()) {
  const e = (await experimentsOf(db, ws, pageId)).find((x) => x.status === "running");
  return e && now.getTime() - Date.parse(e.started_at) <= e.max_days * 86_400_000 ? e : null;
}

/** O que este visitante vê. Só conteúdo publicado (ou a variante de um teste em andamento). */
export async function liveLanding(db: SupabaseClient, ws: string, slug: string, visitor?: string) {
  const r = must(await db.from("landing_pages").select("*").eq("workspace_id", ws).eq("slug", slug).eq("published", true).maybeSingle());
  const page = r.data as PageRow | null;
  if (!page) return null;
  const experiment = await activeExperiment(db, ws, page.id);
  let variant = experiment ? allocate(visitor, experiment.id, experiment.split_b) : "a";
  let content = contentOf(page);
  if (experiment && variant === "b") {
    const v = await versionById(db, ws, page.id, experiment.version_b);
    if (v) content = v.content;
    else variant = "a";
  }
  const versionId = experiment ? (variant === "b" ? experiment.version_b : experiment.version_a) : page.published_version_id ?? "";
  return { page, content: onlyOwn(ws, page.id, content), variant, experiment, versionId };
}

/**
 * Em que variante este pedido ou visita entra, decidido pelo servidor. `shown` (o que o formulário
 * mostrou) só vale quando não há identificador de visitante.
 */
export async function resolveArm(db: SupabaseClient, ws: string, slug: string, visitor?: string, shown?: string) {
  const r = must(await db.from("landing_pages").select("*").eq("workspace_id", ws).eq("slug", slug).eq("published", true).maybeSingle());
  const page = r.data as PageRow | null;
  if (!page) return null;
  const experiment = await activeExperiment(db, ws, page.id);
  const known = validVisitor(visitor) ? visitor : null;
  const variant: "a" | "b" = !experiment ? "a"
    : known ? allocate(known, experiment.id, experiment.split_b) : shown === "b" ? "b" : "a";
  const versionId = experiment ? (variant === "b" ? experiment.version_b : experiment.version_a) : page.published_version_id ?? null;
  const shownContent = experiment && variant === "b" && versionId ? (await versionById(db, ws, page.id, versionId))?.content : null;
  return { pageId: page.id, experimentId: experiment?.id ?? null, variant, versionId, visitor: known, content: shownContent ?? contentOf(page) };
}
export type LandingArm = NonNullable<Awaited<ReturnType<typeof resolveArm>>>;

/** Registra visita, início de formulário ou lead. Repetição não conta duas vezes; sem a migração, não faz nada. */
export async function recordLandingEvent(db: SupabaseClient, ws: string, arm: LandingArm, kind: "view" | "start" | "lead", quoteRequestId?: string) {
  if (!arm.visitor && kind !== "lead") return;
  const insert = await db.from("landing_events").upsert({
    workspace_id: ws, page_id: arm.pageId, experiment_id: arm.experimentId, variant: arm.variant, kind,
    visitor: arm.visitor ?? `pedido-${quoteRequestId}`, quote_request_id: quoteRequestId ?? null,
  }, { onConflict: "workspace_id,page_id,experiment_id,visitor,kind,quote_request_id", ignoreDuplicates: true });
  // Sem a migração 0046, o banco ainda não aceita "start".
  if (insert.error && insert.error.code !== "23505" && !(kind === "start" && insert.error.code === "23514") && !missingTable(insert.error))
    throw new Error(insert.error.message);
}

type Event = { variant: "a" | "b"; visitor: string; kind: "view" | "start" | "lead"; quote_request_id: string | null };

/** Visitantes, leads e pedidos válidos por variante. `orders` null = papel sem acesso ao CRM. */
export async function landingResults(db: SupabaseClient, ws: string, pageId: string, experiment: Experiment | null,
  canSeeOrders: boolean, now = new Date()) {
  const events = await fetchAll<Event>((a, b) => {
    const q = db.from("landing_events").select("variant,visitor,kind,quote_request_id").eq("workspace_id", ws).eq("page_id", pageId);
    return (experiment ? q.eq("experiment_id", experiment.id) : q).order("id").range(a, b);
  });
  const orders = new Set<string>();
  const requestOf = new Map<string, string>();
  if (canSeeOrders) {
    for (const ids of chunks(events.flatMap((e) => e.quote_request_id ?? []))) {
      const rows = must(await db.from("quote_requests").select("id,opportunity_id").eq("workspace_id", ws).in("id", ids)).data;
      for (const q of (rows ?? []) as { id: string; opportunity_id: string | null }[]) if (q.opportunity_id) requestOf.set(q.id, q.opportunity_id);
    }
    for (const ids of chunks([...new Set(requestOf.values())])) {
      const { opps } = await loadOpportunities(db, ws, `id.in.(${ids.join(",")})`);
      const sales = await loadSales(db, ws, opps.map((o) => o.id));
      for (const o of opps) if (isOrder(o, sales)) orders.add(o.id);
    }
  }
  const arm = (v: "a" | "b"): Arm & { started: number; abandoned: number } => {
    const own = events.filter((e) => e.variant === v);
    const views = new Set(own.filter((e) => e.kind === "view").map((e) => e.visitor));
    const leads = own.filter((e) => e.kind === "lead");
    const sent = new Set(leads.map((e) => e.visitor));
    const started = [...new Set(own.filter((e) => e.kind === "start" && views.has(e.visitor)).map((e) => e.visitor))];
    return {
      started: started.length,
      abandoned: started.filter((id) => !sent.has(id)).length,
      views: views.size,
      // Taxa de conversão: só lead de quem teve a visita contada.
      leads: new Set(leads.filter((e) => views.has(e.visitor)).map((e) => e.visitor)).size,
      orders: new Set(leads.flatMap((e) => requestOf.get(e.quote_request_id ?? "") ?? []).filter((id) => orders.has(id))).size,
    };
  };
  const a = arm("a"), b = arm("b");
  const days = experiment ? (Date.parse(experiment.ended_at ?? now.toISOString()) - Date.parse(experiment.started_at)) / 86_400_000 : 0;
  return {
    a, b, showOrders: canSeeOrders,
    verdict: experiment ? conclude(a, b, { minSample: experiment.min_sample, minDays: experiment.min_days, days }) : null,
    expired: experiment?.status === "running" && days > experiment.max_days,
  };
}

/** LGPD: desliga os eventos dos pedidos do titular (a contagem permanece). */
export async function anonymizeLandingEvents(db: SupabaseClient, ws: string, quoteRequestIds: string[]) {
  for (const ids of chunks(quoteRequestIds)) {
    const r = await db.from("landing_events").select("id,page_id,visitor").eq("workspace_id", ws).in("quote_request_id", ids);
    if (r.error && missingTable(r.error)) return;
    for (const e of (must(r).data ?? []) as { id: string; page_id: string; visitor: string }[]) {
      // A visita da mesma pessoa usa o mesmo identificador.
      const same = must(await db.from("landing_events").select("id").eq("workspace_id", ws).eq("visitor", e.visitor)).data as { id: string }[];
      const alias = `anon-${e.id}`;
      for (const row of same) must(await db.from("landing_events").update({ visitor: alias }).eq("workspace_id", ws).eq("id", row.id));
    }
  }
}

export const NEEDS_0046 = "Aplique a migração 0046 para usar este recurso.";
type Redirect = { to_page_id: string | null; reason: "moved" | "removed" };

async function redirectRow(db: SupabaseClient, ws: string, slug: string): Promise<Redirect | null> {
  const r = await db.from("landing_redirects").select("to_page_id,reason").eq("workspace_id", ws).eq("from_slug", slug).maybeSingle();
  if (r.error && missingTable(r.error)) return null;
  return must(r).data as Redirect | null;
}
async function target(db: SupabaseClient, ws: string, id: string) {
  return must(await db.from("landing_pages").select("slug,published").eq("workspace_id", ws).eq("id", id).maybeSingle()).data as
    { slug: string; published: boolean } | null;
}

/**
 * Para onde vai um endereço que não tem página no ar. `to` é o endereço de outra página da operação
 * (null = início do site). Só leva a página publicada e no máximo um salto extra: não há ciclo.
 */
export async function redirectFor(db: SupabaseClient, ws: string, slug: string): Promise<{ to: string | null; permanent: boolean } | null> {
  const first = await redirectRow(db, ws, slug);
  if (!first) return null;
  if (!first.to_page_id) return first.reason === "removed" ? { to: null, permanent: false } : null;
  const page = await target(db, ws, first.to_page_id);
  if (!page) return null;
  if (page.published) return { to: page.slug, permanent: first.reason === "moved" };
  // Mudou de endereço e depois saiu do ar: vale o destino escolhido ao despublicar.
  const next = await redirectRow(db, ws, page.slug);
  if (next?.reason !== "removed") return null;
  const last = next.to_page_id ? await target(db, ws, next.to_page_id) : null;
  return { to: last?.published ? last.slug : null, permanent: false };
}

/** Formulário aberto antes da mudança de endereço continua valendo na página nova. */
export async function movedSlug(db: SupabaseClient, ws: string, slug: string) {
  const r = await redirectRow(db, ws, slug);
  if (r?.reason !== "moved" || !r.to_page_id) return null;
  const page = await target(db, ws, r.to_page_id);
  return page?.published ? page.slug : null;
}

export async function renamePage(db: SupabaseClient, ws: string, pageId: string, slug: string) {
  const page = must(await db.from("landing_pages").select("slug").eq("workspace_id", ws).eq("id", pageId).single()).data as { slug: string };
  if (page.slug === slug) return;
  // A campanha sazonal despublica a página pelo endereço: mudar quebraria esse vínculo.
  const plans = await db.from("seasonal_plans").select("id").eq("workspace_id", ws).eq("landing_slug", page.slug).limit(1);
  if (plans.error && !missingTable(plans.error)) throw new Error(plans.error.message);
  if ((plans.data as unknown[] | null)?.length) throw new Error("Esta página pertence a uma campanha sazonal e o endereço não pode mudar.");
  const r = await db.rpc("rename_landing", { p_ws: ws, p_page: pageId, p_slug: slug });
  if (r.error && (r.error.code === "PGRST202" || /function .*rename_landing.* does not exist/i.test(r.error.message))) throw new Error(NEEDS_0046);
  if (r.error && (r.error.code === "23505" || /duplicate key/i.test(r.error.message))) throw new Error("Já existe outra página com este endereço.");
  must(r);
}

/** Tira do ar e, se pedido, define o destino do endereço: "home" ou o id de outra página. Vazio = não encontrada. */
export async function unpublishTo(db: SupabaseClient, ws: string, pageId: string, to: string) {
  const page = must(await db.from("landing_pages").select("slug").eq("workspace_id", ws).eq("id", pageId).single()).data as { slug: string };
  if (to && to !== "home" && (to === pageId || !await target(db, ws, to))) throw new Error("Destino inválido.");
  await unpublish(db, ws, pageId);
  const clear = await db.from("landing_redirects").delete().eq("workspace_id", ws).eq("from_slug", page.slug);
  if (clear.error && missingTable(clear.error)) {
    if (to) throw new Error(`A página saiu do ar, sem redirecionamento. ${NEEDS_0046}`);
    return;
  }
  must(clear);
  if (to) must(await db.from("landing_redirects").insert({ workspace_id: ws, from_slug: page.slug, to_page_id: to === "home" ? null : to, reason: "removed" }));
}

export type Block = { id: string; name: string; heading: string; body: string };
/** null = migração 0046 não aplicada. */
export async function listBlocks(db: SupabaseClient, ws: string): Promise<Block[] | null> {
  const r = await db.from("landing_blocks").select("id,name,heading,body").eq("workspace_id", ws).order("name").limit(100);
  if (r.error && missingTable(r.error)) return null;
  return (must(r).data ?? []) as Block[];
}
