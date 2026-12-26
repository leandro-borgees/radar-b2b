import type { Metadata } from "next";
import { randomUUID } from "node:crypto";
import { cookies, headers } from "next/headers";
import { notFound, permanentRedirect, redirect } from "next/navigation";
import { appUrl } from "@/lib/env";
import { publicTestimonials } from "@/modules/reputation/service";
import { catalogUrl, getSite, privacyUrl, publishedProducts } from "@/modules/site/data";
import { publicKit } from "@/modules/site/kit";
import { liveLanding, redirectFor } from "@/modules/site/landing";
import { TRACKING_KEYS } from "@/modules/site/origin";
import { today } from "@/lib/format";
import { VISITOR_COOKIE } from "@/modules/site/variant";
import { LandingView } from "../../landing-view";
import { ViewBeacon } from "./view-beacon";

type Props = { params: Promise<{ slug: string; page: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

async function load({ params, searchParams }: Props) {
  const { slug, page } = await params;
  const site = await getSite(slug);
  const live = await liveLanding(site.db, site.ws.id, page, (await cookies()).get(VISITOR_COOKIE)?.value);
  if (!live) {
    const moved = await redirectFor(site.db, site.ws.id, page);
    if (!moved) notFound();
    // Só os parâmetros de rastreamento conhecidos acompanham, para não perder a origem.
    const sp = await searchParams;
    const query = new URLSearchParams(TRACKING_KEYS.flatMap((k) => (typeof sp[k] === "string" ? [[k, sp[k]]] : []))).toString();
    const to = `${moved.to ? `${site.base}/campanha/${moved.to}` : site.base || "/"}${query ? `?${query}` : ""}`;
    if (moved.permanent) permanentRedirect(to);
    redirect(to);
  }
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
  const { slug, live, ws, base, brand, db } = await load(props);
  // Só o que foi escolhido (produtos ou categoria): sem escolha não há vitrine.
  const { product_ids, category_id } = live.content;
  const products = product_ids.length || category_id ? await publishedProducts(ws.id, category_id, product_ids) : [];
  const testimonials = await publicTestimonials(db, ws.id, live.content.testimonial_ids) ?? [];
  const kit = await publicKit(db, ws.id, live.content.kit_id);
  return (
    <>
      <LandingView kit={kit} testimonials={testimonials} today={today(ws.timezone)} content={live.content} products={products} base={base} slug={slug} page={live.page.slug} formKey={randomUUID()}
        variant={live.experiment ? live.variant : undefined} versionId={live.versionId || undefined} privacyUrl={privacyUrl(brand.privacy_url)} />
      <ViewBeacon slug={slug} page={live.page.slug} />
    </>
  );
}
