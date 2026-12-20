import { notFound } from "next/navigation";
import { getSite, publishedProducts } from "@/modules/site/data";
import { EventCta, ProductGrid } from "../../parts";

export default async function CategoryPage({ params }: { params: Promise<{ slug: string; category: string }> }) {
  const { slug, category } = await params;
  const { ws, categories, base } = await getSite(slug);
  const current = categories.find((c) => c.slug === category);
  if (!current) notFound();
  const products = await publishedProducts(ws.id, current.id);
  return (
    <>
      <h1 className="mb-6 text-3xl font-black">{current.name}</h1>
      {products.length ? <ProductGrid products={products} base={base} /> : <p className="mb-4">Ainda não há modelos publicados nesta categoria.</p>}
      <div className="mt-8"><EventCta base={base} /></div>
    </>
  );
}
