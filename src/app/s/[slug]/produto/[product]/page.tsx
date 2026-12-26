import { randomUUID } from "node:crypto";
import { notFound } from "next/navigation";
import { privacyUrl, getSite, publishedProduct } from "@/modules/site/data";
import { CatalogImage } from "../../catalog-image";
import { QuoteForm } from "../../quote-form";

export default async function ProductPage({ params }: { params: Promise<{ slug: string; product: string }> }) {
  const { slug, product } = await params;
  const { ws, brand } = await getSite(slug);
  const p = await publishedProduct(ws.id, product);
  if (!p) notFound();
  const facts: [string, string | null][] = [
    ["Código", p.code], ["Material", p.material], ["Variações", p.variants.map((v) => v.name).join(", ")],
    ["Gravação", p.engraving_types.join(", ")], ["Quantidade mínima", String(p.min_quantity)],
  ];
  return (
    <article className="grid gap-8 md:grid-cols-2">
      <div>
        {p.photos.length
          ? <div className="flex snap-x gap-3 overflow-x-auto">{p.photos.map((ph, i) => <CatalogImage key={ph} path={ph} alt={`${p.name}, foto ${i + 1}`} first={!i} width={720} height={720} sizes="(min-width: 768px) 50vw, 100vw" className="aspect-square h-auto w-full shrink-0 snap-center border-2 border-stone-900 bg-white object-cover" />)}</div>
          : <p className="flex aspect-square items-center justify-center border-2 border-dashed border-stone-400">Sem foto</p>}
      </div>
      <div>
        <h1 className="text-3xl font-black">{p.name}</h1>
        {p.description && <p className="mt-3 whitespace-pre-line">{p.description}</p>}
        <dl className="mt-4 divide-y divide-stone-400 border-y border-stone-400 text-sm">
          {facts.filter(([, v]) => v).map(([k, v]) => <div key={k} className="flex justify-between gap-4 py-2"><dt className="font-semibold">{k}</dt><dd className="text-right">{v}</dd></div>)}
        </dl>
        <a href="#cotar" className="mt-5 inline-block bg-[var(--brand)] px-5 py-3 font-bold text-white">Cotar este modelo</a>
      </div>
      <section id="cotar" className="md:col-span-2">
        <h2 className="mb-4 text-2xl font-black">Cotar este modelo</h2>
        <QuoteForm slug={slug} idempotencyKey={randomUUID()} product={p.slug} variants={p.variants} fields={p.custom_fields} minQuantity={p.min_quantity} privacyUrl={privacyUrl(brand.privacy_url)} />
      </section>
    </article>
  );
}
