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
export const contentSchema = z.object({
  title: z.string().trim().min(3, "Informe o título.").max(160),
  body: text(6000), category_id: text(40), cta: text(60), seo_title: text(70), seo_description: text(170),
  /** Briefing interno: não aparece na página. */
  audience: text(200), keyword: text(120), region: text(120), offer: text(300),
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

/** O que já está no ar não é revalidado: um título curto ou texto longo antigo não pode derrubar a página. */
export const contentOf = (p: PageRow): Content => ({
  cta: "", seo_title: "", seo_description: "", audience: "", keyword: "", region: "", offer: "",
  ...p.extras, title: p.title, body: p.body ?? "", category_id: p.category_id ?? "",
});

/** null = migração 0038 não aplicada. */
export async function listVersions(db: SupabaseClient, ws: string, pageId: string): Promise<Version[] | null> {
  const r = await db.from("landing_page_versions").select("id,number,content,created_at")
    .eq("workspace_id", ws).eq("page_id", pageId).order("number", { ascending: false }).limit(50);
  if (r.error && missingTable(r.error)) return null;
  must(r);
  return (r.data ?? []) as Version[];
}

async function versionById(db: SupabaseClient, ws: string, pageId: string, id: string): Promise<Version | null> {
  const r = await db.from("landing_page_versions").select("id,number,content,created_at")
    .eq("workspace_id", ws).eq("page_id", pageId).eq("id", id).maybeSingle();
  if (r.error && missingTable(r.error)) return null;
  return must(r).data as Version | null;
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
  let last = versions[0]?.number ?? 0;
  // Página publicada antes das versões: guarda o que está no ar para poder voltar.
  if (!last && page.published) await addVersion(db, ws, page.id, ++last, contentOf(page));
  return addVersion(db, ws, page.id, last + 1, content);
}

/** Problemas do texto antes de publicar. `hard` impede; os demais são aviso para quem aprova. */
export function contentWarnings(c: Content) {
  return checkContent([c.title, c.body, c.cta, c.seo_title, c.seo_description].join("\n"), { origin: "human" });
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
  return { page, content, variant, experiment, versionId };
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
  return { pageId: page.id, experimentId: experiment?.id ?? null, variant, versionId, visitor: known };
}
export type LandingArm = NonNullable<Awaited<ReturnType<typeof resolveArm>>>;

/** Registra visita ou lead. Repetição não conta duas vezes; sem a migração, não faz nada. */
export async function recordLandingEvent(db: SupabaseClient, ws: string, arm: LandingArm, kind: "view" | "lead", quoteRequestId?: string) {
  if (!arm.visitor && kind === "view") return;
  const insert = await db.from("landing_events").upsert({
    workspace_id: ws, page_id: arm.pageId, experiment_id: arm.experimentId, variant: arm.variant, kind,
    visitor: arm.visitor ?? `pedido-${quoteRequestId}`, quote_request_id: quoteRequestId ?? null,
  }, { onConflict: "workspace_id,page_id,experiment_id,visitor,kind,quote_request_id", ignoreDuplicates: true });
  if (insert.error && insert.error.code !== "23505" && !missingTable(insert.error)) throw new Error(insert.error.message);
}

type Event = { variant: "a" | "b"; visitor: string; kind: "view" | "lead"; quote_request_id: string | null };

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
  const arm = (v: "a" | "b"): Arm => {
    const own = events.filter((e) => e.variant === v);
    const views = new Set(own.filter((e) => e.kind === "view").map((e) => e.visitor));
    const leads = own.filter((e) => e.kind === "lead");
    return {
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
