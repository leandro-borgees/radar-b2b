import { randomUUID } from "node:crypto";
import { notFound } from "next/navigation";
import { getSite, publishedProducts } from "@/modules/site/data";
import { QuoteForm } from "../../quote-form";
import { ProductGrid } from "../../parts";

export default async function CampaignPage({ params }: { params: Promise<{ slug: string; page: string }> }) {
  const { slug, page } = await params;
  const { db, ws, base } = await getSite(slug);
  const { data } = await db.from("landing_pages").select("slug,title,body,category_id")
    .eq("workspace_id", ws.id).eq("slug", page).eq("published", true).maybeSingle();
  if (!data) notFound();
  // Sem categoria a página não mostra vitrine: nada de produto que não foi escolhido.
  const products = data.category_id ? await publishedProducts(ws.id, data.category_id) : [];
  return (
    <>
      <h1 className="max-w-3xl text-4xl font-black leading-tight">{data.title}</h1>
      {data.body && <p className="mt-4 max-w-2xl whitespace-pre-line text-lg">{data.body}</p>}
      <a href="#cotar" className="mt-5 inline-block bg-[var(--brand)] px-5 py-3 font-bold text-white">Quero opções para meu evento</a>
      {!!products.length && <div className="mt-10"><ProductGrid products={products} base={base} /></div>}
      <section id="cotar" className="mt-10">
        <h2 className="mb-4 text-2xl font-black">Conte sobre o evento</h2>
        <QuoteForm slug={slug} idempotencyKey={randomUUID()} page={data.slug} />
      </section>
    </>
  );
}
