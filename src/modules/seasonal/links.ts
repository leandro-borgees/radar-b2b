/**
 * O que a campanha prepara (rascunhos para revisão) e o que precisa retirar quando é cancelada ou remarcada.
 * No cancelamento, a página e os materiais do próprio sistema saem do ar sozinhos. Rede social não:
 * o Radar registra a retirada para uma pessoa fazer.
 * Anúncio só consta como pausado depois de conferido por leitura na plataforma.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { initialSpec } from "@/modules/ads/form";
import { marginOutlook } from "@/modules/kits/margin-outlook";
import { pauseCampaigns, type PauseOptions } from "@/modules/ads/emergency-pause";
import { specHash } from "@/modules/ads/spec";
import { stopEnrollments } from "@/modules/cadence/service";
import { generate, revoke } from "@/modules/materials/service";
import { cancel as cancelPublication } from "@/modules/marketing/publications";
import { unpublish } from "@/modules/site/landing";
import { toSlug } from "@/modules/site/form";
import { draftText } from "@/modules/studio/service";
import { brl } from "@/lib/format";
import { missingTable } from "./due";
import type { Windows } from "./rules";

export const LINKS_UNAVAILABLE = "Aplique a migração 0047 para preparar rascunhos e acompanhar anúncio e retirada de peças.";

/** Sessão do proprietário: sem ela nenhum anúncio é pausado. */
export type AdPauser = PauseOptions & { owner: SupabaseClient; userId: string };
export type LinkedPlan = {
  id: string; calendar_event_id: string | null; event_name: string; edition: number; windows: Windows;
  budget_cents: number | null; landing_slug: string | null; category_id?: string | null;
};
export type Link = {
  id: string; plan_id: string; kind: "campaign" | "brief" | "material" | "publication" | "landing"; key: string; ref_id: string | null;
  state: "linked" | "pause_pending" | "paused" | "pause_uncertain" | "pause_failed" | "unpublish_pending" | "unpublished";
  detail: string | null;
};
/** `ok: false` = não saiu do ar (ou não deu para saber): fica como pendência para uma pessoa. */
export type Result = { ok: boolean; detail: string };
export type Withdrawal = {
  scheduledCancelled: number; toRemove: number; cadences: number;
  page: Result | null; materials: Result[];
  ads: { campaignId: string; name: string; state: Link["state"]; detail: string }[];
};

const must = <T>(r: { data: T; error: { message: string; code?: string } | null }): T => {
  if (r.error) throw Object.assign(new Error(r.error.message), { code: r.error.code });
  return r.data;
};
/** Tabela de migração ainda não aplicada vale como vazia. */
const optional = <T>(r: { data: T[] | null; error: { message: string; code?: string } | null }): T[] =>
  r.error && missingTable(r.error) ? [] : (must(r) ?? []);
const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

const COLS = "id,plan_id,kind,key,ref_id,state,detail";
/** null = migração 0047 não aplicada. */
export async function loadLinks(db: SupabaseClient, ws: string, planId: string): Promise<Link[] | null> {
  const r = await db.from("seasonal_links").select(COLS).eq("workspace_id", ws).eq("plan_id", planId).order("created_at").limit(500);
  if (r.error && missingTable(r.error)) return null;
  return must(r) as Link[];
}

const mark = async (db: SupabaseClient, ws: string, id: string, state: Link["state"], detail: string | null, userId: string | null = null) =>
  must(await db.from("seasonal_links").update({ state, detail, updated_by: userId, updated_at: new Date().toISOString() })
    .eq("workspace_id", ws).eq("id", id));

/* ---------- Rascunhos ---------- */

type Draft = "campaign" | "brief" | "material";
/** Marca do plano no endereço do material: duas datas de mesmo nome e ano não se confundem. */
const planTag = (planId: string) => planId.slice(0, 8);
/**
 * Um rascunho por tipo e por plano. O vínculo é gravado antes: duas execuções não duplicam.
 * Devolve false se já havia um.
 */
async function once(db: SupabaseClient, ws: string, planId: string, kind: Draft, links: Link[], create: () => Promise<string>) {
  const existing = links.find((l) => l.kind === kind && l.key === "draft");
  // Retirado num cancelamento e campanha reaberta: prepara de novo no mesmo vínculo.
  if (existing?.ref_id && existing.state !== "unpublished") return false;
  let id = existing?.id;
  if (!id) {
    const claim = await db.from("seasonal_links").insert({ workspace_id: ws, plan_id: planId, kind, key: "draft" }).select("id").single();
    if (claim.error?.code === "23505") return false;
    id = (must(claim) as { id: string }).id;
  }
  try {
    const ref = await create();
    must(await db.from("seasonal_links").update({ ref_id: ref, state: "linked", detail: null }).eq("workspace_id", ws).eq("id", id));
    return true;
  } catch (e) {
    must(await db.from("seasonal_links").delete().eq("workspace_id", ws).eq("id", id));
    throw e;
  }
}

/**
 * Anúncio, peças e material como rascunhos para revisão: nada é publicado, enviado ou pago.
 * Os textos saem do modelo por regras (sem IA). Devolve o que foi ou não foi preparado.
 */
export async function prepareDrafts(db: SupabaseClient, ws: string, plan: LinkedPlan,
  o: { userId: string | null; siteBase: string }): Promise<string[]> {
  const links = await loadLinks(db, ws, plan.id);
  if (!links) return [LINKS_UNAVAILABLE];
  const notes: string[] = [];
  const title = `${plan.event_name} ${plan.edition}`;
  const attempt = async (label: string, run: () => Promise<string | null>) => {
    try {
      const note = await run();
      if (note) notes.push(note);
    } catch (e) {
      console.error(e);
      notes.push(`${label} não preparado: ${message(e)}`);
    }
  };

  await attempt("Anúncio", async () => {
    const margin = await marginOutlook(db, ws, { categoryId: plan.category_id });
    const days = Math.max(1, plan.windows.campaign);
    const daily = Math.floor(Number(plan.budget_cents ?? 0) / days);
    if (daily <= 0) return links.some((l) => l.kind === "campaign") ? null
      : "Anúncio não preparado: a campanha não tem orçamento informado.";
    if (margin.blocked && !links.some((l) => l.kind === "campaign")) {
      return `Anúncio não preparado: ${margin.label}. Revise preço ou custo antes de investir verba.`;
    }
    const made = await once(db, ws, plan.id, "campaign", links, async () => {
      const row = { channel: "google_search" as const, name: title, connection_id: null, daily_budget_cents: daily, spec: initialSpec("google_search") };
      return (must(await db.from("campaigns").insert({ ...row, workspace_id: ws, spec_hash: specHash(row) })
        .select("id").single()) as { id: string }).id;
    });
    return made ? `Anúncio em rascunho: ${brl(daily)} por dia (${brl(Number(plan.budget_cents))} em ${days} dias). ${margin.maxDiscountBps === null ? `Atenção, ${margin.label}: não prometa desconto.` : ""}`.trim() : null;
  });

  await attempt("Peças", async () => {
    const current = (await loadLinks(db, ws, plan.id))!;
    const campaign = current.find((l) => l.kind === "campaign" && l.key === "draft")?.ref_id ?? null;
    await once(db, ws, plan.id, "brief", current, async () => {
      const settings = await db.from("radar_settings").select("segments,icp_confirmed_at").eq("workspace_id", ws).maybeSingle();
      // O público entra no texto da peça: só os segmentos, nunca a descrição interna do cliente ideal.
      const icp = settings.data as { segments: string[] | null; icp_confirmed_at: string | null } | null;
      const segments = icp?.icp_confirmed_at ? (icp.segments ?? []).join(", ") : "";
      return (must(await db.from("creative_briefs").insert({
        workspace_id: ws, name: title.slice(0, 160), objective: "Conversão antes da data",
        audience: segments ? `empresas de ${segments}`.slice(0, 300) : "empresas clientes",
        occasion: plan.event_name.slice(0, 120), channel: "Instagram", campaign_id: campaign,
      }).select("id").single()) as { id: string }).id;
    });
    const brief = (await loadLinks(db, ws, plan.id))!.find((l) => l.kind === "brief" && l.key === "draft")?.ref_id;
    if (!brief) return null;
    const have = new Set((must(await db.from("creative_assets").select("kind").eq("workspace_id", ws).eq("brief_id", brief)) as { kind: string }[])
      .map((a) => a.kind));
    const missing = (["post", "email", "ad_text"] as const).filter((k) => !have.has(k));
    for (const kind of missing) await draftText(db, ws, brief, kind);
    return missing.length ? `${missing.length} peça(s) em rascunho no estúdio.` : null;
  });

  await attempt("Material", async () => {
    const made = await once(db, ws, plan.id, "material", (await loadLinks(db, ws, plan.id))!, () =>
      // Endereço próprio: o cancelamento retira este material sem tocar no geral nem no de outra campanha.
      generate(db, ws, "gift_guide", { userId: o.userId, siteBase: o.siteBase, slugSuffix: `${toSlug(title)!.slice(0, 40)}-${planTag(plan.id)}` }));
    return made ? "Material (guia de brindes) em rascunho." : null;
  });
  return notes;
}

/** Liga um anúncio já existente à campanha, para que o cancelamento também o alcance. */
export async function linkCampaign(db: SupabaseClient, ws: string, planId: string, campaignId: string, userId: string) {
  must(await db.from("campaigns").select("id").eq("workspace_id", ws).eq("id", campaignId).single());
  const r = await db.from("seasonal_links").insert({
    workspace_id: ws, plan_id: planId, kind: "campaign", key: campaignId, ref_id: campaignId, updated_by: userId,
  });
  if (r.error && r.error.code !== "23505") must(r);
}

/* ---------- Retirada ---------- */

type Campaign = { id: string; name: string; status: string; external_id: string | null; effective_config: { partial?: { campaignId?: string } } | null };

async function linkedCampaigns(db: SupabaseClient, ws: string, links: Link[]) {
  const mine = links.filter((l) => l.kind === "campaign" && l.ref_id);
  if (!mine.length) return [];
  const rows = must(await db.from("campaigns").select("id,name,status,external_id,effective_config")
    .eq("workspace_id", ws).in("id", mine.map((l) => l.ref_id!))) as Campaign[];
  return rows.map((campaign) => ({ campaign, link: mine.find((l) => l.ref_id === campaign.id)! }));
}
const onPlatform = (c: Campaign) => Boolean(c.external_id || c.effective_config?.partial?.campaignId);

/** Pausa o que foi enviado à plataforma; o que nunca foi perde a aprovação. Sem proprietário, fica pendente. */
export async function pauseLinkedAds(db: SupabaseClient, ws: string, planId: string, ads?: AdPauser): Promise<Withdrawal["ads"]> {
  const links = (await loadLinks(db, ws, planId)) ?? [];
  const found = await linkedCampaigns(db, ws, links);
  for (const { campaign } of found.filter((f) => !onPlatform(f.campaign))) {
    must(await db.from("campaigns").update({ status: "draft", approved_hash: null, approved_by: null, approved_at: null })
      .eq("workspace_id", ws).eq("id", campaign.id).in("status", ["pending_approval", "approved"]));
  }
  const out: Withdrawal["ads"] = [];
  // Envio em andamento ainda não tem ID, mas pode ir ao ar: não se mexe nele e fica pendente.
  for (const { campaign, link } of found.filter((f) => !onPlatform(f.campaign) && f.campaign.status === "publishing")) {
    const detail = "Publicação em andamento: confira na plataforma e pause.";
    await mark(db, ws, link.id, "pause_pending", detail, ads?.userId ?? null);
    out.push({ campaignId: campaign.id, name: campaign.name, state: "pause_pending", detail });
  }
  const live = found.filter((f) => onPlatform(f.campaign));
  if (!live.length) return out;
  let results = new Map<string, { state: Link["state"]; detail: string }>();
  if (ads) {
    const STATE = { paused: "paused", uncertain: "pause_uncertain", failed: "pause_failed", none: "pause_failed" } as const;
    try {
      const rows = await pauseCampaigns(ads.owner, db, ws, ads.userId, live.map((f) => f.campaign.id), ads);
      results = new Map(rows.map((r) => [r.campaignId, { state: STATE[r.state], detail: r.detail ?? "" }]));
    } catch (e) {
      console.error(e);
      results = new Map(live.map((f) => [f.campaign.id, { state: "pause_failed" as const, detail: message(e) }]));
    }
  }
  for (const { campaign, link } of live) {
    const r = results.get(campaign.id)
      ?? { state: "pause_pending" as const, detail: "Não pausado: o proprietário precisa pausar aqui ou na plataforma." };
    await mark(db, ws, link.id, r.state, r.detail, ads?.userId ?? null);
    out.push({ campaignId: campaign.id, name: campaign.name, ...r });
  }
  return out;
}

/** Briefings da campanha: o preparado aqui, os do anúncio ligado e os do calendário editorial para a data. */
async function briefsOf(db: SupabaseClient, ws: string, plan: LinkedPlan, links: Link[]) {
  const ids = new Set(links.flatMap((l) => (l.kind === "brief" && l.ref_id ? [l.ref_id] : [])));
  const campaigns = links.flatMap((l) => (l.kind === "campaign" && l.ref_id ? [l.ref_id] : []));
  if (campaigns.length) {
    for (const b of must(await db.from("creative_briefs").select("id").eq("workspace_id", ws).in("campaign_id", campaigns)) as { id: string }[]) ids.add(b.id);
  }
  if (plan.calendar_event_id) {
    for (const i of optional<{ brief_id: string | null }>(await db.from("editorial_items").select("brief_id")
      .eq("workspace_id", ws).eq("calendar_event_id", plan.calendar_event_id))) if (i.brief_id) ids.add(i.brief_id);
  }
  return [...ids];
}

/** Agendadas são canceladas. Já publicadas, só no cancelamento: registra a retirada que uma pessoa precisa fazer. */
async function withdrawPieces(db: SupabaseClient, ws: string, plan: LinkedPlan, links: Link[] | null, reason: string, mode: "cancel" | "replan") {
  const out = { scheduledCancelled: 0, toRemove: 0 };
  const briefs = await briefsOf(db, ws, plan, links ?? []);
  if (!briefs.length) return out;
  const assets = (must(await db.from("creative_assets").select("id").eq("workspace_id", ws).in("brief_id", briefs)) as { id: string }[]).map((a) => a.id);
  if (!assets.length) return out;
  const pubs = optional<{ id: string; status: string; channel: string; published_url: string | null }>(
    await db.from("piece_publications").select("id,status,channel,published_url").eq("workspace_id", ws)
      .in("asset_id", assets).in("status", ["scheduled", "published"]));
  for (const p of pubs) {
    if (p.status === "scheduled") {
      if ("ok" in await cancelPublication(db, ws, p.id, reason)) out.scheduledCancelled++;
    } else if (mode === "cancel") {
      out.toRemove++;
      if (!links || links.some((l) => l.kind === "publication" && l.key === p.id)) continue;
      must(await db.from("seasonal_links").upsert({
        workspace_id: ws, plan_id: plan.id, kind: "publication", key: p.id, ref_id: p.id, state: "unpublish_pending",
        detail: `Retirar manualmente (${p.channel}): ${p.published_url ?? "endereço não informado"}`,
      }, { onConflict: "workspace_id,plan_id,kind,key", ignoreDuplicates: true }));
    }
  }
  return out;
}

/** Planos com anúncio sem pausa confirmada, para a lista avisar mesmo sem abrir a campanha. */
export async function unpausedPlans(db: SupabaseClient, ws: string) {
  const rows = optional<{ plan_id: string }>(await db.from("seasonal_links").select("plan_id").eq("workspace_id", ws)
    .in("state", ["pause_pending", "pause_failed", "pause_uncertain"]).limit(500));
  return new Set(rows.map((r) => r.plan_id));
}

/** Campanha reaberta: o registro da página retirada deixa de valer. */
export async function forgetLandingWithdrawal(db: SupabaseClient, ws: string, planId: string) {
  const r = await db.from("seasonal_links").delete().eq("workspace_id", ws).eq("plan_id", planId).eq("kind", "landing");
  if (r.error && !missingTable(r.error)) must(r);
}

/** Planos com algo esperando retirada manual. */
export async function pendingRemovals(db: SupabaseClient, ws: string) {
  const rows = optional<{ plan_id: string }>(await db.from("seasonal_links").select("plan_id").eq("workspace_id", ws)
    .eq("state", "unpublish_pending").limit(500));
  return new Set(rows.map((r) => r.plan_id));
}

/** A pessoa informa que tirou a publicação do ar. */
export async function confirmRemoved(db: SupabaseClient, ws: string, linkId: string, userId: string, now = new Date()) {
  must(await db.from("seasonal_links").update({ state: "unpublished", updated_by: userId, updated_at: now.toISOString() })
    .eq("workspace_id", ws).eq("id", linkId).in("kind", ["publication", "material", "landing"]).eq("state", "unpublish_pending"));
}

/** Registro do que aconteceu na retirada. Devolve false se o banco ainda não aceita o tipo (sem a 0051). */
async function record(db: SupabaseClient, ws: string, planId: string, kind: "material" | "landing", key: string, refId: string, r: Result) {
  const done = await db.from("seasonal_links").upsert({
    workspace_id: ws, plan_id: planId, kind, key, ref_id: refId, state: r.ok ? "unpublished" : "unpublish_pending",
    detail: r.detail, updated_at: new Date().toISOString(),
  }, { onConflict: "workspace_id,plan_id,kind,key" });
  if (!done.error) return true;
  if (done.error.code === "23514" || missingTable(done.error)) return false;
  must(done);
  return false;
}

/** Página da campanha sai do ar e o teste A/B é interrompido. Página usada por outra campanha fica. */
async function withdrawLanding(db: SupabaseClient, ws: string, plan: LinkedPlan, mode: "cancel" | "replan"): Promise<Result | null> {
  const slug = plan.landing_slug;
  if (!slug) return null;
  const page = must(await db.from("landing_pages").select("id,published").eq("workspace_id", ws).eq("slug", slug).maybeSingle()) as
    { id: string; published: boolean } | null;
  if (!page) return null;
  const others = must(await db.from("seasonal_plans").select("id").eq("workspace_id", ws).eq("landing_slug", slug)
    .neq("status", "cancelled").neq("id", plan.id).limit(1)) as { id: string }[];
  if (others.length) return { ok: true, detail: `Página /${slug} mantida: é usada por outra campanha.` };
  const running = optional<{ id: string }>(await db.from("landing_experiments").select("id")
    .eq("workspace_id", ws).eq("page_id", page.id).eq("status", "running"));
  if (!page.published && !running.length) return null;
  let result: Result = { ok: true, detail: `Página /${slug} fora do ar.` }, failure: unknown = null;
  try {
    try {
      await unpublish(db, ws, page.id);
    } catch (e) {
      // Sem a migração 0038 não há versões nem teste: basta tirar do ar.
      console.error("despublicação", page.id, message(e));
      must(await db.from("landing_pages").update({ published: false }).eq("workspace_id", ws).eq("id", page.id));
    }
  } catch (e) {
    failure = e;
    result = { ok: false, detail: `Página /${slug} NÃO saiu do ar, tire manualmente: ${message(e)}` };
  }
  const saved = mode === "cancel" && await record(db, ws, plan.id, "landing", page.id, page.id, result);
  // Sem onde registrar a pendência, o erro sobe e a retirada é tentada de novo.
  if (failure && !saved) throw failure;
  return result;
}

type MaterialRow = { id: string; slug: string; title: string; status: string };

/**
 * Materiais publicados preparados por esta campanha saem do ar. Cada campanha tem o próprio endereço
 * (todas as versões dele são dela); material antigo, no endereço geral, só sai se a versão no ar for
 * exatamente a ligada. Rascunho não está no ar e fica como está.
 */
async function withdrawMaterials(db: SupabaseClient, ws: string, plan: LinkedPlan, links: Link[]): Promise<Result[]> {
  const mine = links.filter((l) => l.kind === "material" && l.ref_id && l.state !== "unpublished");
  if (!mine.length) return [];
  const shared = new Set((must(await db.from("seasonal_links").select("ref_id,plan_id").eq("workspace_id", ws).eq("kind", "material")
    .neq("plan_id", plan.id).in("ref_id", mine.map((l) => l.ref_id!))) as { ref_id: string; plan_id: string }[]).map((l) => l.ref_id));
  const out: Result[] = [];
  for (const link of mine.filter((l) => !shared.has(l.ref_id!))) {
    let result: Result, ref = link.ref_id!;
    try {
      const base = must(await db.from("materials").select("id,slug,title,status").eq("workspace_id", ws).eq("id", ref).maybeSingle()) as MaterialRow | null;
      if (!base) continue;
      const live = must(await db.from("materials").select("id,slug,title,status").eq("workspace_id", ws).eq("slug", base.slug)
        .eq("status", "published").maybeSingle()) as MaterialRow | null;
      if (!live) continue;
      if (live.id !== base.id && !base.slug.endsWith(`-${planTag(plan.id)}`)) {
        result = { ok: false, detail: `Material "${live.title}" continua no ar: outra versão no endereço geral. Confira se é desta campanha.` };
      } else {
        ref = live.id;
        await revoke(db, ws, live.id);
        result = { ok: true, detail: `Material "${live.title}" fora do ar.` };
      }
    } catch (e) {
      console.error("retirada de material", ref, message(e));
      result = { ok: false, detail: `Material NÃO saiu do ar, revogue manualmente: ${message(e)}` };
    }
    await record(db, ws, plan.id, "material", link.key, ref, result);
    out.push(result);
  }
  return out;
}

/**
 * Só cadências de recompra ou prospecção de contatos das empresas alertadas, iniciadas depois do alerta.
 * Proposta e atendimento seguem. Cancelar encerra; remarcar pausa.
 */
async function withdrawCadences(db: SupabaseClient, ws: string, plan: LinkedPlan, mode: "cancel" | "replan") {
  // Alerta descartado pela própria remarcação ainda conta; o descartado por uma pessoa, não.
  const alerts = (must(await db.from("retention_actions").select("company_id,created_at,status,outcome").eq("workspace_id", ws)
    .like("dedupe_key", `season:${plan.id}:%`)) as { company_id: string | null; created_at: string | Date; status: string; outcome: string | null }[])
    .filter((a) => a.status !== "dismissed" || /^Data (mudou|adiada)/.test(a.outcome ?? ""));
  const since = new Map<string, number>();
  for (const a of alerts) {
    if (!a.company_id) continue;
    since.set(a.company_id, Math.min(since.get(a.company_id) ?? Infinity, new Date(a.created_at).getTime()));
  }
  const ids = new Set<string>();
  if (since.size) {
    const contacts = must(await db.from("contacts").select("id,company_id").eq("workspace_id", ws).in("company_id", [...since.keys()])) as
      { id: string; company_id: string }[];
    const cadences = (must(await db.from("cadences").select("id").eq("workspace_id", ws).in("purpose", ["repurchase", "prospecting"])) as { id: string }[])
      .map((c) => c.id);
    if (contacts.length && cadences.length) {
      const rows = must(await db.from("cadence_enrollments").select("id,contact_id,started_at").eq("workspace_id", ws)
        .in("cadence_id", cadences).in("contact_id", contacts.map((c) => c.id)).in("status", ["active", "paused"])) as
        { id: string; contact_id: string; started_at: string | Date }[];
      const company = new Map(contacts.map((c) => [c.id, c.company_id]));
      for (const r of rows) if (new Date(r.started_at).getTime() >= since.get(company.get(r.contact_id)!)!) ids.add(r.id);
    }
  }
  let n = 0;
  for (const id of ids) {
    n += await stopEnrollments(db, ws, { id }, `Campanha sazonal ${plan.event_name} ${plan.edition} ${mode === "cancel" ? "cancelada" : "remarcada"}`,
      mode === "cancel" ? "stopped" : "paused");
  }
  return n;
}

export async function withdrawLinked(db: SupabaseClient, ws: string, plan: LinkedPlan, reason: string,
  mode: "cancel" | "replan", ads?: AdPauser): Promise<Withdrawal> {
  // O anúncio primeiro: é o único que continua gastando.
  const paused = await pauseLinkedAds(db, ws, plan.id, ads);
  const links = await loadLinks(db, ws, plan.id);
  const pieces = await withdrawPieces(db, ws, plan, links, reason, mode);
  // Remarcação não revoga material: a campanha continua.
  const materials = mode === "cancel" ? await withdrawMaterials(db, ws, plan, links ?? []) : [];
  const page = await withdrawLanding(db, ws, plan, mode);
  return { ...pieces, page, materials, cadences: await withdrawCadences(db, ws, plan, mode), ads: paused };
}

const AD_TEXT = { paused: "pausado (conferido)", pause_uncertain: "pausa não confirmada", pause_failed: "NÃO pausado", pause_pending: "NÃO pausado" };
/** Frase para a tela, sem afirmar o que não foi conferido. */
export function withdrawalText(w: Withdrawal) {
  return [
    "Alertas abertos descartados.",
    w.page?.detail ?? "",
    ...w.materials.map((m) => m.detail),
    w.scheduledCancelled ? `${w.scheduledCancelled} publicação(ões) agendada(s) cancelada(s).` : "",
    w.toRemove ? `PENDENTE em rede social: ${w.toRemove} peça(s) já publicada(s), retire manualmente.` : "",
    w.cadences ? `${w.cadences} cadência(s) encerrada(s).` : "",
    ...w.ads.map((a) => `Anúncio "${a.name}": ${AD_TEXT[a.state as keyof typeof AD_TEXT]}.`),
  ].filter(Boolean).join(" ");
}
