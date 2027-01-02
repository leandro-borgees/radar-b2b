/**
 * Agendamento com publicação manual assistida: no horário, a pessoa exporta, publica no canal próprio e
 * informa aqui. A publicação por API (Facebook e Instagram) fica em social-adapter.ts e só vale com
 * autorização própria; o estado dela vem em `api`.
 */
import { randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isOrder } from "@/modules/reports/metrics";
import { loadOpportunities, loadSales, missingTable } from "@/modules/reports/sales";
import { chunks, fetchAll } from "@/modules/reports/fetch";
import { loadBrand, restrictedTerms, UNAVAILABLE } from "./brand";
import { deliveriesFor, type Delivery } from "./deliveries";

/** Canais agendáveis e as UTMs que `classify()` devolve para o mesmo canal. */
export const PUBLISH_CHANNELS = {
  instagram: { label: "Instagram", source: "instagram", medium: "social" },
  facebook: { label: "Facebook", source: "facebook", medium: "social" },
  linkedin: { label: "LinkedIn", source: "linkedin", medium: "social" },
  email: { label: "E-mail", source: "email", medium: "email" },
  blog: { label: "Blog ou site", source: "site", medium: "content" },
  google_business: { label: "Perfil da Empresa no Google", source: "google_business", medium: "social" },
  google_ads: { label: "Anúncio Google", source: "google", medium: "cpc" },
  meta_ads: { label: "Anúncio Meta", source: "meta", medium: "cpc" },
} as const;
export type PublishChannel = keyof typeof PUBLISH_CHANNELS;

export function trackedUrl(base: string, channel: PublishChannel, campaign: string, code: string) {
  const u = new URL(base);
  const c = PUBLISH_CHANNELS[channel];
  u.searchParams.set("utm_source", c.source);
  u.searchParams.set("utm_medium", c.medium);
  u.searchParams.set("utm_campaign", campaign.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "conteudo");
  u.searchParams.set("utm_content", code);
  return u.toString();
}

export type Publication = {
  id: string; asset_id: string; channel: PublishChannel; scheduled_at: string; status: "scheduled" | "published" | "cancelled";
  code: string; tracked_url: string | null; published_url: string | null; published_at: string | null; cancel_reason: string | null;
  /** Último envio por API; ausente quando nunca houve. */
  api?: Delivery;
};
const COLS = "id,asset_id,channel,scheduled_at,status,code,tracked_url,published_url,published_at,cancel_reason";

export const publicationLabel = (p: Pick<Publication, "status" | "scheduled_at" | "api">, now = new Date()) =>
  p.status === "cancelled" ? "Cancelada" : p.status === "published" ? (p.api?.state === "published" ? "Publicada pela API (confirmada)" : "Publicada manualmente (informado)")
    : new Date(p.scheduled_at) <= now ? "Aguardando publicação manual" : "Agendada";

/** Sem `assetId`: a fila em aberto, do horário mais antigo (vencidas primeiro) ao mais distante. */
export async function loadPublications(db: SupabaseClient, ws: string, assetId?: string) {
  let q = db.from("piece_publications").select(COLS).eq("workspace_id", ws);
  q = assetId ? q.eq("asset_id", assetId) : q.eq("status", "scheduled");
  const { data, error } = await q.order("scheduled_at", { ascending: !assetId }).limit(100);
  if (error) {
    if (missingTable(error)) return { available: false, rows: [] as Publication[] };
    throw new Error(error.message);
  }
  const rows = data as unknown as Publication[];
  const api = await deliveriesFor(db, ws, "publication_id", rows.map((p) => p.id));
  // Em ordem de autorização: fica o mais recente.
  for (const d of api.rows) rows.find((p) => p.id === d.publication_id)!.api = d;
  return { available: true, rows, apiAvailable: api.available };
}

export type AssetRow = {
  id: string; brief_id: string | null; kind: string; version: number; body: string | null;
  storage_path: string | null; status: string; license_note: string | null; is_simulation: boolean;
};
const ASSET_COLS = "id,brief_id,kind,version,body,storage_path,status,license_note,is_simulation";
export async function loadAsset(db: SupabaseClient, ws: string, id: string) {
  const { data, error } = await db.from("creative_assets").select(ASSET_COLS).eq("workspace_id", ws).eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return data as AssetRow | null;
}
/** Só o texto: imagem não tem termo restrito verificável por aqui. */
async function recheckAsset(db: SupabaseClient, ws: string, a: AssetRow) {
  if (a.kind === "image" || a.kind === "mockup" || !a.body) return [];
  const { brand } = await loadBrand(db, ws);
  return restrictedTerms(a.body, brand);
}

/** Só a versão aprovada exata, conferida de novo contra a marca. */
export async function approvedAsset(db: SupabaseClient, ws: string, assetId: string) {
  const a = await loadAsset(db, ws, assetId);
  if (!a || !["approved", "exported"].includes(a.status)) return { error: "Só peça aprovada é agendada ou publicada." };
  if ((await recheckAsset(db, ws, a)).length) return { error: "A marca mudou depois da aprovação. Crie uma nova versão." };
  return { asset: a, note: "" };
}

export async function schedule(db: SupabaseClient, ws: string, userId: string, input:
  { assetId: string; channel: string; at: Date; url?: string | null }, now = new Date(), _review?: unknown) {
  if (!(input.channel in PUBLISH_CHANNELS)) return { error: "Escolha o canal." };
  const channel = input.channel as PublishChannel;
  if (!(input.at.getTime() > now.getTime())) return { error: "Escolha uma data futura." };
  const url = input.url?.trim();
  if (url && !/^https?:\/\/\S+$/i.test(url)) return { error: "O endereço de destino precisa começar com http:// ou https://." };
  const res = await approvedAsset(db, ws, input.assetId);
  if ("error" in res) return { error: res.error! };
  let campaign = "conteudo";
  if (res.asset!.brief_id) {
    const b = await db.from("creative_briefs").select("name").eq("workspace_id", ws).eq("id", res.asset!.brief_id).maybeSingle();
    campaign = (b.data as { name: string } | null)?.name ?? campaign;
  }
  const code = `p-${randomBytes(5).toString("hex")}`;
  const { data, error } = await db.from("piece_publications").insert({
    workspace_id: ws, asset_id: input.assetId, channel, scheduled_at: input.at.toISOString(), code,
    tracked_url: url ? trackedUrl(url, channel, campaign, code) : null, created_by: userId,
  }).select("id").single();
  if (error) {
    if (error.code === "23505") return { error: "Esta peça já está agendada neste canal." };
    return { error: missingTable(error) ? UNAVAILABLE : "Não foi possível agendar." };
  }
  return { id: (data as { id: string }).id, note: res.note! };
}

export async function cancel(db: SupabaseClient, ws: string, id: string, reason: string) {
  const api = await deliveriesFor(db, ws, "publication_id", [id]);
  if (api.rows.some((d) => d.state === "sending" || d.state === "uncertain")) {
    return { error: "Há um envio por API sem confirmação. Confira o resultado antes de cancelar." };
  }
  if (api.rows.some((d) => d.state === "approved")) {
    const off = await db.from("social_deliveries").update({ state: "revoked" }).eq("workspace_id", ws).eq("publication_id", id).eq("state", "approved").select("id");
    if (off.error) throw new Error(off.error.message);
    // O job passou a enviar entre a leitura e a retirada: não dá para cancelar agora.
    if (!off.data?.length) return { error: "O envio por API acabou de começar. Confira o resultado antes de cancelar." };
  }
  const { data } = await db.from("piece_publications")
    .update({ status: "cancelled", cancel_reason: reason.trim().slice(0, 300) || "não informado" })
    .eq("workspace_id", ws).eq("id", id).eq("status", "scheduled").select("id");
  return data?.length ? { ok: true as const } : { error: "Só agendamento em aberto é cancelado." };
}

export async function markPublished(db: SupabaseClient, ws: string, userId: string, id: string, url: string, now = new Date()) {
  const link = url.trim();
  if (!/^https?:\/\/\S+$/i.test(link)) return { error: "Informe o endereço da publicação feita." };
  const { data } = await db.from("piece_publications").select("asset_id,status").eq("workspace_id", ws).eq("id", id).maybeSingle();
  const p = data as { asset_id: string; status: string } | null;
  if (p?.status !== "scheduled") return { error: "Este agendamento não está em aberto." };
  const res = await approvedAsset(db, ws, p.asset_id);
  if ("error" in res) return { error: res.error! };
  const api = await deliveriesFor(db, ws, "publication_id", [id]);
  if (api.rows.some((d) => d.state === "sending")) return { error: "O envio por API está em andamento. Aguarde o resultado." };
  if (api.rows.some((d) => d.state === "approved" || d.state === "uncertain")) {
    // Registro manual encerra a autorização: o job não posta de novo.
    const off = await db.from("social_deliveries").update({ state: "revoked", error: "Publicação registrada manualmente." })
      .eq("workspace_id", ws).eq("publication_id", id).in("state", ["approved", "uncertain"]).select("id");
    if (off.error) throw new Error(off.error.message);
    if (!off.data?.length) return { error: "O envio por API acabou de começar. Aguarde o resultado." };
  }
  const done = await db.from("piece_publications")
    .update({ status: "published", published_url: link, published_by: userId, published_at: now.toISOString() })
    .eq("workspace_id", ws).eq("id", id).eq("status", "scheduled").select("id");
  return done.data?.length ? { ok: true as const } : { error: "O agendamento mudou; recarregue a página." };
}

export type Result = { leads: number; opportunities: number; orders: number; revenueCents: number };
/**
 * Pedidos do site cuja UTM traz o código da publicação, até o pedido válido (mesma regra da meta).
 * Publicação sem link rastreável não tem resultado: null, não zero.
 */
export async function results(db: SupabaseClient, ws: string, pubs: Pick<Publication, "id" | "code" | "tracked_url">[]) {
  const out = new Map<string, Result | null>(pubs.map((p) => [p.id, p.tracked_url ? { leads: 0, opportunities: 0, orders: 0, revenueCents: 0 } : null]));
  const byCode = new Map(pubs.filter((p) => p.tracked_url).map((p) => [p.code, p.id]));
  if (!byCode.size) return out;
  const requests = (await fetchAll<{ opportunity_id: string | null; origin: { utm_content?: string } | null }>((a, b) =>
    db.from("quote_requests").select("id,opportunity_id,origin").eq("workspace_id", ws).order("id").range(a, b)))
    .filter((r) => byCode.has(r.origin?.utm_content ?? ""));
  const oppIds = [...new Set(requests.flatMap((r) => r.opportunity_id ?? []))];
  const opps = new Map<string, Awaited<ReturnType<typeof loadOpportunities>>["opps"][number]>();
  for (const part of chunks(oppIds)) {
    for (const o of (await loadOpportunities(db, ws, part.map((id) => `id.eq.${id}`).join(","))).opps) opps.set(o.id, o);
  }
  const sales = await loadSales(db, ws, [...opps.keys()]);
  const counted = new Set<string>();
  for (const r of requests) {
    const row = out.get(byCode.get(r.origin!.utm_content!)!)!;
    row.leads++;
    const o = r.opportunity_id ? opps.get(r.opportunity_id) : undefined;
    if (!o || counted.has(o.id)) continue;
    counted.add(o.id);
    row.opportunities++;
    if (isOrder(o, sales)) { row.orders++; row.revenueCents += sales.get(o.id)?.netCents ?? 0; }
  }
  return out;
}
