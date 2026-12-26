/** Briefings e materiais no banco. A IA entra por `write`, para o mesmo código servir tela, agente e teste. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { brandGuidance, loadBrand, restrictedTerms } from "@/modules/marketing/brand";
import { promptGuidance } from "@/modules/learning/texts";
import { preflightPiece } from "@/modules/quality/piece";
import { activeSkill, traced } from "@/modules/skills/active";
import { COPY_SYSTEM, copyInput, dbKind, template, verify, type Brief, type Facts, type Finding, type Format, type TextKind } from "./rules";

export const copySchema = z.object({ body: z.string().min(1).max(6000) });
export type Writer = (system: string, data: string) => Promise<{ body: string; model: string; costMicros?: number | null } | { error: string }>;

export type BriefRow = Brief & { id: string; name: string; product_id: string | null; campaign_id: string | null };
const BRIEF_COLS = "id,name,objective,audience,product_id,occasion,channel,campaign_id";

const must = <T>(r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};

export async function loadBrief(db: SupabaseClient, ws: string, id: string) {
  return must(await db.from("creative_briefs").select(BRIEF_COLS).eq("workspace_id", ws).eq("id", id).maybeSingle()) as BriefRow | null;
}

/** Só o que está cadastrado. Preço e prazo dependem de o usuário poder ler product_commercials. Custo nunca sai. */
export async function loadFacts(db: SupabaseClient, ws: string, productId: string | null): Promise<Facts | null> {
  if (!productId) return null;
  const p = must(await db.from("products").select("id,name,description,material,code,variants,engraving_types,min_quantity,available")
    .eq("workspace_id", ws).eq("id", productId).maybeSingle()) as {
    id: string; name: string; description: string | null; material: string | null; code: string | null;
    variants: { name?: string }[] | null; engraving_types: string[] | null; min_quantity: number; available: boolean;
  } | null;
  if (!p) return null;
  const c = must(await db.from("product_commercials").select("price_tiers,supplier_lead_days,art_days,personalization_days,conditions")
    .eq("workspace_id", ws).eq("product_id", productId).maybeSingle()) as {
    price_tiers: Facts["priceTiers"]; supplier_lead_days: number | null; art_days: number | null;
    personalization_days: number | null; conditions: string | null;
  } | null;
  return {
    productId: p.id, name: p.name, description: p.description, material: p.material, code: p.code,
    variants: (p.variants ?? []).map((v) => v.name ?? "").filter(Boolean), engraving: p.engraving_types ?? [],
    minQuantity: p.min_quantity, available: p.available, priceTiers: c?.price_tiers ?? [],
    leadDays: [c?.supplier_lead_days, c?.art_days, c?.personalization_days].filter((d): d is number => d != null),
    conditions: c?.conditions ?? null,
  };
}

type NewAsset = {
  briefId: string; parentId?: string | null; version?: number; kind: string; format?: Format | null; body: string;
  source: "ai" | "rules" | "upload"; prompt?: string | null; refs: Record<string, unknown>;
  provider?: string | null; model?: string | null; costMicros?: number | null; license?: string | null;
};
async function insertAsset(db: SupabaseClient, ws: string, a: NewAsset) {
  const row = must(await db.from("creative_assets").insert({
    workspace_id: ws, brief_id: a.briefId, parent_id: a.parentId ?? null, version: a.version ?? 1, kind: a.kind,
    format: a.format ?? null, body: a.body, source: a.source, prompt: a.prompt ?? null, refs: a.refs,
    provider: a.provider ?? null, model: a.model ?? null, cost_micros: a.costMicros ?? null, license_note: a.license ?? null,
  }).select("id").single()) as { id: string };
  return row.id;
}

/** Cria um rascunho. Texto da IA com afirmação sem base é descartado em favor do modelo por regras. */
export async function draftText(db: SupabaseClient, ws: string, briefId: string, kind: TextKind,
  opts: { format?: Format | null; write?: Writer; provider?: string | null; audit?: SupabaseClient } = {}) {
  const brief = await loadBrief(db, ws, briefId);
  if (!brief) throw new Error("Briefing não encontrado.");
  const facts = await loadFacts(db, ws, brief.product_id);
  const input = copyInput(kind, brief, facts);
  const { brand } = await loadBrand(db, ws);
  const system = COPY_SYSTEM + await promptGuidance(db, ws, "copy") + brandGuidance(brand, brief.channel);
  // Sem IA não há o que orientar; o rascunho já nasce para revisão humana, o que atende a APROVAÇÃO.
  const skill = opts.write ? await activeSkill(opts.audit ?? db, ws, "texto-de-material") : null;
  const run = traced(opts.audit ?? db, ws, skill, "studio", opts.write);
  const prompt = system + (skill?.guidance ?? "");
  let ai = run.fn ? await run.fn(prompt, input).catch(() => ({ error: "Falha na IA" })) : { error: "IA não configurada" };
  let notice: string | null = "error" in ai ? ai.error : null;
  let rejected: Finding[] = [];
  if (!("error" in ai)) {
    rejected = [...verify(ai.body, facts), ...restrictedTerms(ai.body, brand)];
    if (rejected.length) {
      notice = "A IA afirmou algo que não está no cadastro ou que a marca proíbe; o texto foi descartado";
      ai = { error: notice };
    }
  }
  const body = "error" in ai ? template(kind, brief, facts) : ai.body;
  // O público/ocasião digitados também são conferidos: o que sobrar fica sinalizado na peça.
  const flags = [...verify(body, facts), ...restrictedTerms(body, brand)];
  const id = await insertAsset(db, ws, {
    briefId, kind: dbKind(kind), format: opts.format, body,
    ...("error" in ai
      ? { source: "rules" as const, prompt: null }
      : { source: "ai" as const, prompt: `${prompt}\n${input}`, provider: opts.provider, model: ai.model, costMicros: ai.costMicros }),
    refs: { productId: brief.product_id, skill: ("error" in ai ? null : run.used()) ?? undefined, partner: kind === "partner" || undefined, flags, ...(rejected.length ? { rejected } : {}) },
  });
  return { id, source: "error" in ai ? "rules" as const : "ai" as const, notice, flags };
}

export type AssetRow = {
  id: string; brief_id: string | null; parent_id: string | null; kind: string; format: string | null; version: number;
  body: string | null; storage_path: string | null; status: string; source: string; prompt: string | null;
  refs: Record<string, unknown>; provider: string | null; model: string | null; cost_micros: number | null;
  license_note: string | null; approved_at: string | null; created_at: string; is_simulation: boolean;
};
export const ASSET_COLS = "id,brief_id,parent_id,kind,format,version,body,storage_path,status,source,prompt,refs,provider,model,cost_micros,license_note,approved_at,created_at,is_simulation";
export async function loadAsset(db: SupabaseClient, ws: string, id: string) {
  return must(await db.from("creative_assets").select(ASSET_COLS).eq("workspace_id", ws).eq("id", id).maybeSingle()) as AssetRow | null;
}

export async function recheckAsset(db: SupabaseClient, ws: string, a: AssetRow) {
  // Imagem não tem texto verificável; a conferência dela é visual, na revisão.
  if (a.kind === "image" || a.kind === "mockup") return [];
  const brief = a.brief_id ? await loadBrief(db, ws, a.brief_id) : null;
  const { brand } = await loadBrand(db, ws);
  return [...verify(a.body ?? "", await loadFacts(db, ws, brief?.product_id ?? null)), ...restrictedTerms(a.body ?? "", brand)];
}

/** Edição nunca sobrescreve: cria a próxima versão como rascunho. */
export async function newVersion(db: SupabaseClient, ws: string, id: string, body: string) {
  const a = await loadAsset(db, ws, id);
  if (!a || !a.brief_id || ["image", "video", "mockup"].includes(a.kind)) throw new Error("Esta peça não aceita edição de texto.");
  const siblings = must(await db.from("creative_assets").select("version").eq("workspace_id", ws).eq("brief_id", a.brief_id)
    .eq("kind", a.kind).order("version", { ascending: false }).limit(1)) as { version: number }[];
  const flags = await recheckAsset(db, ws, { ...a, body });
  const newId = await insertAsset(db, ws, {
    briefId: a.brief_id, parentId: a.id, version: (siblings[0]?.version ?? a.version) + 1, kind: a.kind,
    format: a.format as Format | null, body, source: a.source as NewAsset["source"], prompt: a.prompt,
    refs: { ...a.refs, flags, edited: true }, provider: a.provider, model: a.model, license: a.license_note,
  });
  return { id: newId, flags };
}

const FROM: Record<string, string[]> = { in_review: ["draft", "rejected"], approved: ["in_review"], rejected: ["in_review"] };
/** Revisão e aprovação. Reconfere os dados atuais; o banco confere o papel de quem aprova. */
export async function setStatus(db: SupabaseClient, ws: string, id: string, to: "in_review" | "approved" | "rejected") {
  const a = await loadAsset(db, ws, id);
  if (!a || !FROM[to].includes(a.status)) return { error: "Situação da peça não permite esta ação." };
  if (to !== "rejected") {
    if ((a.kind === "image" || a.kind === "video") && !a.storage_path) return { error: "O arquivo ainda não foi gerado." };
    const flags = await recheckAsset(db, ws, a);
    if (flags.length) return { error: `Corrija antes: ${flags.map((f) => `${f.label} ("${f.excerpt}")`).join("; ")}.` };
  }
  const { data, error } = await db.from("creative_assets").update({ status: to })
    .eq("workspace_id", ws).eq("id", id).eq("status", a.status).select("id");
  if (error) return { error: error.message };
  return data?.length ? { ok: true as const } : { error: "A peça mudou; recarregue a página." };
}

/** Só material aprovado sai; um preço que mudou depois da aprovação bloqueia. */
export async function markExported(db: SupabaseClient, ws: string, id: string,
  guard: { admin?: SupabaseClient } = {}) {
  const a = await loadAsset(db, ws, id);
  if (!a || !["approved", "exported"].includes(a.status)) return { error: "Só material aprovado é exportado." };
  const flags = await recheckAsset(db, ws, a);
  if (flags.length) return { error: "O cadastro mudou depois da aprovação. Crie uma nova versão." };
  // Só o servidor grava achados.
  const quality = await preflightPiece(guard.admin ?? db, ws, a);
  if (!quality.allowed) return { error: quality.reason };
  must(await db.from("creative_assets").update({ status: "exported" }).eq("workspace_id", ws).eq("id", id).select("id"));
  return { asset: a };
}

export type Metrics = { days: number; impressions: number; clicks: number; costCents: number };
/** Só métricas reais (API ou arquivo importado) cujo criativo seja esta peça. Sem isso: null. */
export async function pieceMetrics(db: SupabaseClient, ws: string, assetId: string): Promise<Metrics | null> {
  const rows = must(await db.from("ad_metrics").select("impressions,clicks,cost_cents,source").eq("workspace_id", ws)
    .eq("creative_key", assetId).in("source", ["api", "file"]).limit(1000)) as { impressions: number; clicks: number; cost_cents: number }[];
  if (!rows.length) return null;
  return rows.reduce((t, r) => ({ days: t.days + 1, impressions: t.impressions + Number(r.impressions),
    clicks: t.clicks + Number(r.clicks), costCents: t.costCents + Number(r.cost_cents) }), { days: 0, impressions: 0, clicks: 0, costCents: 0 });
}
