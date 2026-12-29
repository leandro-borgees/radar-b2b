/**
 * A proposta como o cliente a vê: a mesma versão imutável serve a página e o PDF.
 * Só colunas e campos públicos; custo e margem nunca são lidos aqui.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { catalogUrl } from "@/lib/catalog-url";
import { brl, date, today } from "@/lib/format";
import { renderPdf } from "@/modules/materials/pdf";
import type { Brand } from "@/modules/site/data";
import { loadPdfImage, omittedNote, type PdfImage } from "./pdf-image";
import { PUBLIC_VERSION_COLUMNS, publicItems, type Item } from "./pricing";
import { readLink } from "./proposal-link";
import { isDeclined } from "./proposal-public";

type Version = {
  id: string; version: number; status: string; items: unknown; freight_cents: number; discount_cents: number; total_cents: number;
  scope: string | null; delivery_estimate: string | null; valid_until: string;
};
export type Proposal = {
  company: string; quote: { number: number; billed_by: string }; version: Version; items: Item[];
  superseded: boolean; expired: boolean; declined: boolean; logo: string | null; images: (string | null)[];
  /** Código do produto de cada item, quando cadastrado. */
  codes: (string | null)[]; subtotal: number; taxes: string;
  /** Arquivos do armazenamento para o PDF. Só quando a versão foi congelada na publicação. */
  files: { logo: string | null; images: (string | null)[] };
};

/** O que a publicação congelou (migração 0053). */
type Assets = { logo?: { url?: string; path?: string } | null; tax_note?: string | null; items?: { photo?: string | null; code?: string | null }[] };

export async function loadProposal(db: SupabaseClient, token: string, now = new Date()):
  Promise<{ state: "missing" | "closed" | "updating" } | ({ state: "ok" } & Proposal)> {
  const link = await readLink(db, token);
  if (!link) return { state: "missing" };
  if (link.revoked_at || new Date(link.expires_at) <= now) return { state: "closed" };
  const ws = link.workspace_id;
  const versions = () => db.from("quote_versions").select(PUBLIC_VERSION_COLUMNS).eq("workspace_id", ws).eq("quote_id", link.quote_id);
  const [quote, newest, space] = await Promise.all([
    db.from("quotes").select("number,billed_by").eq("workspace_id", ws).eq("id", link.quote_id).maybeSingle(),
    versions().in("status", ["published", "approved", "changes_requested"]).order("version", { ascending: false }).limit(1).maybeSingle(),
    db.from("workspaces").select("name,timezone,brand").eq("id", ws).maybeSingle(),
  ]);
  // Versão fixa do link; sem ela (link antigo), vale a mais nova.
  const pinned = link.quote_version_id && link.quote_version_id !== (newest.data as Version | null)?.id
    ? await versions().eq("id", link.quote_version_id).maybeSingle() : newest;
  const version = pinned.data as unknown as Version | null;
  if (!quote.data || !version || !space.data) return { state: "updating" };
  const decision = version.status === "changes_requested"
    ? (await db.from("proposal_decisions").select("comment").eq("workspace_id", ws).eq("quote_version_id", version.id).maybeSingle()).data
    : null;
  const brand = (space.data.brand ?? {}) as Brand & { logo_url?: string; display_name?: string; tax_note?: string };
  const items = publicItems(version.items);
  // Consulta à parte: sem a migração 0053 a coluna não existe e a proposta segue o catálogo atual.
  const stored = await db.from("quote_versions").select("public_assets").eq("workspace_id", ws).eq("id", version.id).maybeSingle();
  const saved = (stored.data as { public_assets?: Assets | null } | null)?.public_assets;
  const frozen = saved?.items ? saved : null;
  const live = frozen ? null : await catalogAssets(db, ws, items);
  const extras = items.map((_, n) => (frozen ? frozen.items![n] : live![n]) ?? {});
  const logo = frozen ? frozen.logo : brand.logo_url?.startsWith("https://") ? { url: brand.logo_url } : brand.logo_path ? { path: brand.logo_path } : null;
  return {
    state: "ok", company: brand.display_name || brand.name || (space.data.name as string), quote: quote.data as Proposal["quote"], version: { ...version, items }, items,
    superseded: version.id !== (newest.data as Version | null)?.id,
    expired: isoDay(version.valid_until) < today(space.data.timezone as string, now),
    declined: isDeclined(decision?.comment as string | undefined),
    logo: logo?.url ?? (logo?.path ? catalogUrl(logo.path) : null),
    images: extras.map((x) => (x.photo ? catalogUrl(x.photo) : null)),
    codes: extras.map((x) => x.code ?? null),
    subtotal: items.reduce((s, i) => s + i.quantity * i.unit_price_cents, 0),
    taxes: (frozen ? frozen.tax_note : brand.tax_note?.trim()) || "não informado",
    files: { logo: frozen?.logo?.path ?? null, images: items.map((_, n) => (frozen ? extras[n].photo ?? null : null)) },
  };
}

const isoDay = (d: unknown) => (d instanceof Date ? d.toISOString() : String(d)).slice(0, 10);

/** Foto e código atuais de cada item: o produto com o nome do item; sem nome igual, o vinculado. Falha só tira os dois. */
async function catalogAssets(db: SupabaseClient, ws: string, items: Item[]) {
  if (!items.length) return [];
  const { data } = await db.from("products").select("id,name,code,photos").eq("workspace_id", ws).limit(1000);
  const products = (data ?? []) as { id: string; name: string; code: string | null; photos: string[] | null }[];
  return items.map((i) => {
    // Texto trocado para outro produto do catálogo não pode mostrar a foto do anterior.
    const product = products.find((p) => p.name.trim().toLowerCase() === i.description.trim().toLowerCase())
      ?? products.find((p) => p.id === i.product_id);
    return { photo: product?.photos?.[0] ?? null, code: product?.code?.trim() || null };
  });
}

/** Lê um arquivo do catálogo. Só armazenamento próprio: o PDF nunca busca endereço externo. */
export type LoadImage = (path: string) => Promise<Uint8Array | null>;
const fromStorage = (db: SupabaseClient): LoadImage => async (path) => {
  const { data } = await db.storage.from("catalog").download(path);
  return data ? new Uint8Array(await data.arrayBuffer()) : null;
};

export function proposalPdf(p: Proposal, pictures: { logo?: PdfImage | null; items?: (PdfImage | null)[] } = {}, extraNotes: string[] = []) {
  const v = p.version;
  const notes = [
    v.status === "approved" ? "Proposta aprovada."
      : p.declined ? "Proposta recusada."
      : v.status === "changes_requested" ? "Ajuste solicitado nesta versão."
      : p.superseded ? "Há uma versão mais nova desta proposta. Peça o link atualizado ao seu atendimento."
      : p.expired ? "A validade desta proposta terminou."
      : "Para aprovar, pedir revisão ou tirar dúvida, use o link da proposta.",
  ];
  return renderPdf({
    title: `Proposta ${p.quote.number}, versão ${v.version}`,
    intro: `${p.company}. Faturamento: ${p.quote.billed_by}. Válida até ${date(v.valid_until)}. Previsão de entrega: ${date(v.delivery_estimate)}.`,
    sections: [
      { heading: "Itens", items: p.items.map((i, n) => `${[p.codes[n] && `Cód. ${p.codes[n]}`, i.description, i.variant, i.engraving].filter(Boolean).join(" · ")}: ${i.quantity} un. × ${brl(i.unit_price_cents)} = ${brl(i.quantity * i.unit_price_cents)}`) },
      { heading: "Valores", items: [`Subtotal: ${brl(p.subtotal)}`, `Frete: ${brl(v.freight_cents)}`, ...(v.discount_cents > 0 ? [`Desconto: ${brl(v.discount_cents)}`] : []), `Impostos: ${p.taxes}`, `Total: ${brl(v.total_cents)}`] },
      ...(v.scope ? [{ heading: "Escopo e condições", items: v.scope.split("\n").map((l) => l.trim()).filter(Boolean) }] : []),
    ],
    notes: [...notes, ...extraNotes],
  }, { logo: pictures.logo, images: [pictures.items ?? []] });
}

const IMAGE_BUDGET = 3_000_000;

export async function proposalFile(db: SupabaseClient, token: string, load: LoadImage = fromStorage(db)) {
  const p = await loadProposal(db, token);
  if (p.state !== "ok") return null;
  const seen = new Map<string, Promise<PdfImage | null>>();
  // Imagem que não abre fica de fora, com aviso no PDF.
  const picture = (path: string | null) => {
    if (!path) return Promise.resolve(null);
    if (!seen.has(path)) seen.set(path, load(path).then((b) => (b ? loadPdfImage(b) : null)).catch(() => null));
    return seen.get(path)!;
  };
  const [logo, ...items] = await Promise.all([picture(p.files.logo), ...p.files.images.slice(0, 30).map(picture)]);
  // A resposta do servidor tem limite de tamanho: logo primeiro, depois os itens; o que não couber fica de fora.
  const fits = new Map<PdfImage, boolean>();
  let left = IMAGE_BUDGET;
  const within = (image: PdfImage | null) => {
    if (!image) return null;
    if (!fits.has(image)) {
      const size = image.data.length + (image.mask?.length ?? 0);
      fits.set(image, size <= left);
      if (size <= left) left -= size;
    }
    return fits.get(image) ? image : null;
  };
  const kept = { logo: within(logo), items: items.map(within) };
  // O que a página online mostra e o PDF não: arquivo que falhou, endereço externo ou versão sem arquivos congelados.
  const missing = new Set<string>();
  if (p.logo && !kept.logo) missing.add(p.logo);
  p.images.forEach((url, n) => { if (url && !kept.items[n]) missing.add(url); });
  return { name: `proposta-${p.quote.number}-v${p.version.version}.pdf`, bytes: proposalPdf(p, kept, missing.size ? [omittedNote(missing.size)] : []) };
}
