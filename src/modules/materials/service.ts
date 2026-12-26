/** Versões, aprovação, revogação e relatório dos materiais. Gravação com o cliente do servidor. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { sha256 } from "@/lib/crypto";
import { today } from "@/lib/format";
import { stable } from "@/modules/agents/approvals";
import { preflightContent, qualitySummary, type Reviewer } from "@/modules/quality/preflight";
import { amountsIn, checkContent } from "@/modules/quality/rules";
import { addDays } from "@/modules/radar/deadline";
import { chunks, fetchAll } from "@/modules/reports/fetch";
import { outcomeOf } from "@/modules/reports/outcome";
import { missingTable } from "@/modules/reports/sales";
import { toSlug } from "@/modules/site/form";
import { buildMaterial, TYPES, type MaterialContent, type MaterialType, type Source } from "./templates";

export const UNAVAILABLE = "Aplique a migração 0037 para usar os materiais.";
const must = <T>(r: { data: T; error: { message: string; code?: string } | null }): T => {
  if (r.error) throw Object.assign(new Error(r.error.message), { code: r.error.code });
  return r.data;
};

export type Material = {
  id: string; type: MaterialType; slug: string; version: number; title: string; content: MaterialContent; as_of: string;
  expires_on: string | null; interest: string | null; status: "draft" | "published" | "superseded" | "revoked"; approved_at: string | null;
};
export const COLUMNS = "id,type,slug,version,title,content,as_of,expires_on,interest,status,approved_at";

/** Somente campos públicos: custo, margem, fornecedor e condições nunca são lidos para material. */
export async function loadSource(db: SupabaseClient, ws: string, siteBase: string, now = new Date()): Promise<Source> {
  const space = must(await db.from("workspaces").select("name,slug,brand,timezone").eq("id", ws).single()) as
    { name: string; slug: string; brand: { name?: string; whatsapp?: string; logo_path?: string } | null; timezone: string };
  const products = must(await db.from("products").select("id,name,description,material,min_quantity,category_id,engraving_types,photos")
    .eq("workspace_id", ws).eq("published", true).eq("available", true).order("name").limit(500)) as
    { id: string; name: string; description: string | null; material: string | null; min_quantity: number; category_id: string | null; engraving_types: string[] | null; photos: string[] | null }[];
  const categories = new Map((must(await db.from("categories").select("id,name").eq("workspace_id", ws).limit(200)) as { id: string; name: string }[])
    .map((c) => [c.id, c.name]));
  const tiers = new Map((must(await db.from("product_commercials").select("product_id,price_tiers").eq("workspace_id", ws).limit(1000)) as
    { product_id: string; price_tiers: { min_quantity: number; unit_price_cents: number }[] }[]).map((t) => [t.product_id, t.price_tiers]));
  const kits = must(await db.from("kits").select("name,occasion,tier,items").eq("workspace_id", ws).eq("active", true).order("name").limit(100)) as
    { name: string; occasion: string; tier: string; items: { product_id: string; per_kit: number }[] }[];
  const events = must(await db.from("calendar_events").select("name,year,month,starts_on,date_status,source_name,source_url").eq("workspace_id", ws)
    .eq("active", true).in("category", ["seasonal", "corporate"]).order("month").limit(500)) as Source["events"];
  const names = new Map(products.map((p) => [p.id, p.name]));
  return {
    today: today(space.timezone, now), events,
    brand: { name: space.brand?.name || space.name, whatsapp: space.brand?.whatsapp || null, logo: space.brand?.logo_path || null, site: `${siteBase.replace(/\/$/, "")}/s/${space.slug}` },
    products: products.map((p) => ({
      name: p.name, description: p.description, material: p.material, min_quantity: p.min_quantity,
      category: p.category_id ? categories.get(p.category_id) ?? null : null, engraving_types: p.engraving_types ?? [], tiers: tiers.get(p.id) ?? [], photo: p.photos?.[0] ?? null,
    })),
    // Kit com item fora do site fica de fora inteiro.
    kits: kits.filter((k) => k.items.length && k.items.every((i) => names.has(i.product_id)))
      .map((k) => ({ name: k.name, occasion: k.occasion, tier: k.tier, items: k.items.map((i) => ({ name: names.get(i.product_id)!, per_kit: i.per_kit })) })),
  };
}

/** Briefing interno da versão: orienta quem revisa; não entra no PDF nem no site. */
export type Briefing = { objective?: string; segment?: string; focus?: string };
export const NEEDS_0046 = "Aplique a migração 0046 para registrar briefing e segmento.";

/** Recorte da variação usando só o que existe: uma categoria do catálogo ou uma ocasião de kit. */
function applyFocus(source: Source, focus: string): Source {
  const [kind, value] = [focus.slice(0, focus.indexOf(":")), focus.slice(focus.indexOf(":") + 1)];
  if (kind === "category") {
    const products = source.products.filter((p) => p.category === value);
    const names = new Set(products.map((p) => p.name));
    return { ...source, products, kits: source.kits.filter((k) => k.items.every((i) => names.has(i.name))) };
  }
  if (kind === "occasion") return { ...source, kits: source.kits.filter((k) => k.occasion === value) };
  return source;
}

async function insertVersion(db: SupabaseClient, ws: string, row: {
  type: MaterialType; slug: string; content: MaterialContent; as_of: string; interest: string | null; created_by: string | null; briefing: Briefing | null;
}) {
  const last = must(await db.from("materials").select("version").eq("workspace_id", ws).eq("slug", row.slug)
    .order("version", { ascending: false }).limit(1)) as { version: number }[];
  const { briefing, ...rest } = row;
  const r = await db.from("materials").insert({
    workspace_id: ws, version: (last[0]?.version ?? 0) + 1, title: row.content.title, content_hash: sha256(stable(row.content)), ...rest,
    // A coluna só vai quando há briefing: sem a migração 0046 o resto continua funcionando.
    ...(briefing ? { briefing } : {}),
  }).select("id").single();
  if (r.error?.code === "23505") throw new Error("Outra versão foi criada agora. Tente de novo.");
  if (r.error && briefing && (r.error.code === "PGRST204" || r.error.code === "42703")) throw new Error(NEEDS_0046);
  return (must(r) as { id: string }).id;
}

export async function generate(db: SupabaseClient, ws: string, type: MaterialType,
  o: { userId: string | null; siteBase: string; interest?: string | null; now?: Date; segment?: string; objective?: string; focus?: string;
    /** Endereço próprio sem mudar título nem interesse (campanha sazonal). */
    slugSuffix?: string }) {
  const segment = o.segment?.trim().slice(0, 60) ?? "", objective = o.objective?.trim().slice(0, 500) ?? "", focus = o.focus ?? "";
  if (focus && !segment) throw new Error("Informe o segmento para usar um recorte.");
  // Recorte sem efeito geraria uma "variação" igual ao material geral.
  const effective = focus.startsWith("category:") ? ["gift_guide", "event_checklist", "kit_catalog", "budget_guide"]
    : focus.startsWith("occasion:") ? ["kit_catalog"] : [];
  if (focus && !effective.includes(type)) throw new Error("Este recorte não muda este material. Escolha outro ou deixe sem recorte.");
  const source = applyFocus(await loadSource(db, ws, o.siteBase, o.now), focus);
  const built = buildMaterial(type, source);
  const content = segment ? { ...built, title: `${built.title} · ${segment}` } : built;
  // Segmento tem endereço próprio: publicar a variação não aposenta o material geral.
  if (segment && !toSlug(segment)) throw new Error("Informe o segmento com letras ou números.");
  const slug = [toSlug(TYPES[type]), segment && toSlug(segment), o.slugSuffix && toSlug(o.slugSuffix)].filter(Boolean).join("-").slice(0, 80);
  return insertVersion(db, ws, {
    type, slug, content, as_of: source.today, interest: segment || o.interest || null, created_by: o.userId,
    briefing: segment || objective ? { segment, objective, focus } : null,
  });
}

const line = (max: number) => z.string().trim().max(max);
const editSchema = z.object({
  title: line(200).min(3, "Informe o título."), intro: line(1000),
  sections: z.array(z.object({ heading: line(160).min(1, "Toda seção precisa de um título."), text: line(2000).default(""), items: z.array(line(2000).min(1)).max(600) }))
    .min(1, "Deixe ao menos uma seção.").max(600),
  notes: z.array(line(1000).min(1)).max(20),
});
export type Edit = z.input<typeof editSchema>;

const texts = (c: Pick<MaterialContent, "title" | "intro" | "sections" | "notes">) =>
  [c.title, c.intro, ...c.sections.flatMap((s) => [s.heading, s.text ?? "", ...s.items]), ...c.notes];
function checkText(c: Pick<MaterialContent, "title" | "intro" | "sections" | "notes">) {
  const hard = checkContent(texts(c).join("\n"), { origin: "human" }).find((f) => f.severity === "hard");
  if (hard) throw new Error(`O texto não pode ser usado: ${hard.fix}`);
}

/** Editar cria a versão seguinte como rascunho; a versão de origem nunca muda de conteúdo. */
export async function edit(db: SupabaseClient, ws: string, id: string, input: Edit, userId: string | null) {
  const base = must(await db.from("materials").select("type,slug,content,as_of,interest,status").eq("workspace_id", ws).eq("id", id).maybeSingle()) as
    { type: MaterialType; slug: string; content: MaterialContent; as_of: string; interest: string | null; status: string } | null;
  if (!base) throw new Error("Material não encontrado.");
  if (base.status === "revoked") throw new Error("Material revogado não é editado. Gere um novo.");
  const parsed = editSchema.safeParse(input);
  if (!parsed.success) throw new Error(parsed.error.issues[0].message);
  // Preço vem só do catálogo: linha com valor em reais pode ser removida, nunca criada ou alterada.
  const known = new Set(texts(base.content));
  if (texts(parsed.data).some((t) => /R\$|\breais\b|\d,\d{2}\b/i.test(t) && !known.has(t)))
    throw new Error("Preço vem do catálogo: não altere nem escreva valores em reais. Ajuste a tabela e gere de novo.");
  checkText(parsed.data);
  const content: MaterialContent = { ...base.content, ...parsed.data };
  const briefing = await db.from("materials").select("briefing").eq("workspace_id", ws).eq("id", id).maybeSingle();
  const next = await insertVersion(db, ws, {
    type: base.type, slug: base.slug, content, as_of: String(new Date(base.as_of).toISOString()).slice(0, 10), interest: base.interest, created_by: userId,
    briefing: (briefing.data as { briefing: Briefing | null } | null)?.briefing ?? null,
  });
  if (base.status === "draft") must(await db.from("materials").update({ status: "superseded" }).eq("workspace_id", ws).eq("id", id));
  return next;
}

export type Checks = { facts: boolean; brand: boolean; rights: boolean };

/** Aprovar publica a versão e aposenta a anterior, cujos links deixam de baixar. */
export async function publish(db: SupabaseClient, ws: string, id: string, userId: string, checks: Checks, now = new Date(), review?: Reviewer) {
  if (!checks.facts || !checks.brand || !checks.rights) throw new Error("Confirme fatos, marca e direitos antes de publicar.");
  const material = must(await db.from("materials").select("slug,type,status,content,as_of").eq("workspace_id", ws).eq("id", id).maybeSingle()) as
    { slug: string; type: MaterialType; status: string; content: MaterialContent; as_of: string } | null;
  if (material?.status !== "draft") throw new Error("Só um rascunho pode ser publicado.");
  checkText(material.content);
  // Os valores vêm do próprio conteúdo: a edição já impede criar ou alterar preço.
  const body = texts(material.content).join("\n");
  const quality = await preflightContent(db, ws, {
    channel: "material", subjectId: id, text: body, backing: { amounts: amountsIn(body).map((a) => a.cents), texts: [] }, review, now,
  });
  if (!quality.allowed) throw new Error(quality.reason);
  const space = must(await db.from("workspaces").select("timezone").eq("id", ws).single()) as { timezone: string };
  // Preço envelhece mais rápido e conta da data do catálogo, não da aprovação (editar não renova).
  const expires = material.type === "budget_guide"
    ? addDays(String(new Date(material.as_of).toISOString()).slice(0, 10), 90) : addDays(today(space.timezone, now), 180);
  if (expires < today(space.timezone, now)) throw new Error("Os preços desta versão venceram. Gere o material de novo.");
  const old = must(await db.from("materials").update({ status: "superseded" })
    .eq("workspace_id", ws).eq("slug", material.slug).eq("status", "published").select("id")) as { id: string }[];
  const published = await db.from("materials").update({
    status: "published", checks, approved_by: userId, approved_at: now.toISOString(), published_at: now.toISOString(),
    expires_on: expires,
  }).eq("workspace_id", ws).eq("id", id);
  if (published.error) {
    // Sem a nova, a anterior continua no ar.
    if (old[0]) await db.from("materials").update({ status: "published" }).eq("workspace_id", ws).eq("id", old[0].id);
    throw new Error(published.error.message);
  }
  return { note: qualitySummary(quality) };
}

export async function revoke(db: SupabaseClient, ws: string, id: string, now = new Date()) {
  must(await db.from("materials").update({ status: "revoked", revoked_at: now.toISOString() }).eq("workspace_id", ws).eq("id", id));
}

export async function markTest(db: SupabaseClient, ws: string, downloadId: string, test: boolean) {
  must(await db.from("material_downloads").update({ is_test: test }).eq("workspace_id", ws).eq("id", downloadId));
}

export type Download = {
  id: string; slug: string; contact_id: string | null; opportunity_id: string | null; delivered_at: string | null;
  marketing_opt_in: boolean; is_test: boolean; origin: { channel?: string; utm_campaign?: string }; created_at: string;
};

/**
 * Por material, sem testes. Cotações e pedidos contam só oportunidades que a captura abriu:
 * quem já estava no funil não é atribuído ao material. Visitas: aberturas da página de captura, sem identificar ninguém.
 */
export async function report(db: SupabaseClient, ws: string) {
  const rows = await fetchAll<Download>((a, b) => db.from("material_downloads")
    .select("id,slug,contact_id,opportunity_id,delivered_at,marketing_opt_in,is_test,origin,created_at")
    .eq("workspace_id", ws).order("id").range(a, b));
  const real = rows.filter((r) => !r.is_test);
  const born = new Set<string>();
  for (const part of chunks([...new Set(real.flatMap((r) => (r.opportunity_id ? [r.opportunity_id] : [])))])) {
    for (const o of must(await db.from("opportunities").select("id").eq("workspace_id", ws).in("id", part)
      .like("dedupe_key", "material:%")) as { id: string }[]) born.add(o.id);
  }
  const probe = await db.from("material_visits").select("id").eq("workspace_id", ws).limit(1);
  if (probe.error && !missingTable(probe.error)) throw new Error(probe.error.message);
  // null = migração 0046 não aplicada: não se mede, em vez de mostrar zero.
  // "*": a contagem de robôs (0061) vem quando existe.
  const visits = probe.error ? null : await fetchAll<{ slug: string; visits: number; robot_visits?: number | null }>((a, b) => db.from("material_visits")
    .select("*").eq("workspace_id", ws).order("id").range(a, b));
  const bySlug = [];
  for (const slug of [...new Set([...real, ...(visits ?? [])].map((r) => r.slug))].sort()) {
    const mine = real.filter((r) => r.slug === slug);
    const seen = visits?.filter((v) => v.slug === slug) ?? null;
    const measured = seen?.filter((v) => v.robot_visits != null) ?? [];
    // Robôs: null = não medido. Visitas brutas só existem onde houve a medição.
    const robots = measured.length ? measured.reduce((t, v) => t + v.robot_visits!, 0) : null;
    const humans = seen && seen.reduce((t, v) => t + v.visits, 0);
    bySlug.push({
      slug, visits: humans, robots, rawVisits: robots === null ? null : measured.reduce((t, v) => t + v.visits, 0) + robots, captures: mine.length, contacts: new Set(mine.map((r) => r.contact_id)).size,
      delivered: mine.filter((r) => r.delivered_at).length,
      // Um por contato: pedir ou baixar de novo não infla a entrega.
      uniqueDelivered: new Set(mine.filter((r) => r.delivered_at).map((r) => r.contact_id ?? r.id)).size, optIns: mine.filter((r) => r.marketing_opt_in).length,
      ...await outcomeOf(db, ws, mine.flatMap((r) => (r.opportunity_id && born.has(r.opportunity_id) ? [r.opportunity_id] : []))),
    });
  }
  return { bySlug, rows: rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, 30) };
}
