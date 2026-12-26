/**
 * A proposta como o cliente a vê: a mesma versão imutável serve a página e o PDF.
 * Só colunas e campos públicos; custo e margem nunca são lidos aqui.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { brl, date, today } from "@/lib/format";
import { renderPdf } from "@/modules/materials/pdf";
import { catalogUrl, type Brand } from "@/modules/site/data";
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
};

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
  const brand = (space.data.brand ?? {}) as Brand & { logo_url?: string; display_name?: string };
  const items = publicItems(version.items);
  return {
    state: "ok", company: brand.display_name || brand.name || (space.data.name as string), quote: quote.data as Proposal["quote"], version: { ...version, items }, items,
    superseded: version.id !== (newest.data as Version | null)?.id,
    expired: isoDay(version.valid_until) < today(space.data.timezone as string, now),
    declined: isDeclined(decision?.comment as string | undefined),
    logo: brand.logo_url?.startsWith("https://") ? brand.logo_url : brand.logo_path ? catalogUrl(brand.logo_path) : null,
    images: await productImages(db, ws, items),
  };
}

const isoDay = (d: unknown) => (d instanceof Date ? d.toISOString() : String(d)).slice(0, 10);

/** Primeira foto do catálogo de cada item: o produto com o nome do item; sem nome igual, o vinculado. Falha só tira a imagem. */
async function productImages(db: SupabaseClient, ws: string, items: Item[]) {
  if (!items.length) return [];
  const { data } = await db.from("products").select("id,name,photos").eq("workspace_id", ws).limit(1000);
  const products = (data ?? []) as { id: string; name: string; photos: string[] | null }[];
  return items.map((i) => {
    // Texto trocado para outro produto do catálogo não pode mostrar a foto do anterior.
    const product = products.find((p) => p.name.trim().toLowerCase() === i.description.trim().toLowerCase())
      ?? products.find((p) => p.id === i.product_id);
    return product?.photos?.[0] ? catalogUrl(product.photos[0]) : null;
  });
}

export function proposalPdf(p: Proposal) {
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
      { heading: "Itens", items: p.items.map((i) => `${[i.description, i.variant, i.engraving].filter(Boolean).join(" · ")}: ${i.quantity} × ${brl(i.unit_price_cents)} = ${brl(i.quantity * i.unit_price_cents)}`) },
      { heading: "Valores", items: [`Frete: ${brl(v.freight_cents)}`, ...(v.discount_cents > 0 ? [`Desconto: ${brl(v.discount_cents)}`] : []), `Total: ${brl(v.total_cents)}`] },
      ...(v.scope ? [{ heading: "Escopo e condições", items: v.scope.split("\n").map((l) => l.trim()).filter(Boolean) }] : []),
    ],
    notes,
  });
}

export async function proposalFile(db: SupabaseClient, token: string) {
  const p = await loadProposal(db, token);
  if (p.state !== "ok") return null;
  return { name: `proposta-${p.quote.number}-v${p.version.version}.pdf`, bytes: proposalPdf(p) };
}
