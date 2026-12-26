import { randomUUID } from "node:crypto";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ghostCls } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { today } from "@/lib/format";
import { adminClient } from "@/lib/supabase/admin";
import { publicKit } from "@/modules/site/kit";
import { publicTestimonials } from "@/modules/reputation/service";
import { privacyUrl, publishedProducts } from "@/modules/site/data";
import { listVersions } from "@/modules/site/landing";
import { LandingView } from "@/app/s/[slug]/landing-view";

export default async function Preview({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ versao?: string }> }) {
  const { supabase, workspace } = await requireContext(["owner", "commercial_manager", "media"]);
  const { id } = await params;
  const { versao } = await searchParams;
  const { data: page } = await supabase.from("landing_pages").select("slug").eq("workspace_id", workspace.id).eq("id", id).maybeSingle();
  if (!page) notFound();
  const version = (await listVersions(supabase, workspace.id, id))?.find((v) => v.id === versao);
  if (!version) notFound();
  const color = /^#[0-9a-f]{6}$/i.test(workspace.brand.color ?? "") ? workspace.brand.color! : "#1f4d3f";
  const { product_ids, category_id } = version.content;
  const products = product_ids.length || category_id ? await publishedProducts(workspace.id, category_id, product_ids) : [];
  const testimonials = await publicTestimonials(adminClient(), workspace.id, version.content.testimonial_ids) ?? [];
  const kit = await publicKit(adminClient(), workspace.id, version.content.kit_id);
  return (
    <>
      <p className="mb-3 flex flex-wrap items-center gap-3 rounded-md bg-amber-50 p-3 text-sm text-amber-900">
        Prévia da versão {version.number}: ninguém de fora vê isto e o formulário não envia.
        <Link className={ghostCls} href={`/site/paginas/${id}`}>Voltar</Link>
      </p>
      <div style={{ "--brand": color } as React.CSSProperties} className="bg-[#f4f1ea] p-4 text-stone-900">
        <LandingView kit={kit} testimonials={testimonials} today={today(workspace.timezone)} content={version.content} products={products} base={`/s/${workspace.slug}`} slug={workspace.slug}
          page={page.slug} formKey={randomUUID()} preview privacyUrl={privacyUrl(workspace.brand.privacy_url)} />
      </div>
    </>
  );
}
