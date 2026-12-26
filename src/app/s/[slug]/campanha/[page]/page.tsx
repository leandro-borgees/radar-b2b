import type { Metadata } from "next";
import { randomUUID } from "node:crypto";
import { cookies, headers } from "next/headers";
import { notFound } from "next/navigation";
import { appUrl } from "@/lib/env";
import { catalogUrl, getSite, publishedProducts } from "@/modules/site/data";
import { liveLanding } from "@/modules/site/landing";
import { VISITOR_COOKIE } from "@/modules/site/variant";
import { LandingView } from "../../landing-view";
import { ViewBeacon } from "./view-beacon";

type Props = { params: Promise<{ slug: string; page: string }> };

async function load({ params }: Props) {
  const { slug, page } = await params;
  const site = await getSite(slug);
  const live = await liveLanding(site.db, site.ws.id, page, (await cookies()).get(VISITOR_COOKIE)?.value);
  if (!live) notFound();
  return { slug, live, ...site };
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const { slug, live, base, brand, name } = await load(props);
  const h = await headers();
  // Domínio próprio só quando o visitante chegou por ele; há domínios usados apenas para iframe.
  const origin = base === "" ? `https://${h.get("x-forwarded-host") ?? h.get("host")}` : appUrl();
  const url = `${origin}${base === "" ? "" : `/s/${slug}`}/campanha/${live.page.slug}`;
  const c = live.content;
  const title = c.seo_title || c.title;
  const description = c.seo_description || c.body.split("\n")[0].slice(0, 160) || undefined;
  return {
    title, description, alternates: { canonical: url },
    openGraph: { title, description, url, siteName: name, type: "website", locale: "pt_BR", ...(brand.logo_path ? { images: [catalogUrl(brand.logo_path)] } : {}) },
  };
}

export default async function CampaignPage(props: Props) {
  const { slug, live, ws, base } = await load(props);
  // Sem categoria a página não mostra vitrine: nada de produto que não foi escolhido.
  const products = live.content.category_id ? await publishedProducts(ws.id, live.content.category_id) : [];
  return (
    <>
      <LandingView content={live.content} products={products} base={base} slug={slug} page={live.page.slug} formKey={randomUUID()}
        variant={live.experiment ? live.variant : undefined} versionId={live.versionId || undefined} />
      <ViewBeacon slug={slug} page={live.page.slug} />
    </>
  );
}
