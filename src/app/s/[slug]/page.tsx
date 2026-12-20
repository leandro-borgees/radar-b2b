import Link from "next/link";
import { getSite, publishedProducts } from "@/modules/site/data";
import { EventCta, ProductGrid } from "./parts";

export default async function Home({ params }: { params: Promise<{ slug: string }> }) {
  const { db, ws, brand, base, name } = await getSite((await params).slug);
  const [products, { data: pages }] = await Promise.all([
    publishedProducts(ws.id),
    db.from("landing_pages").select("slug,title").eq("workspace_id", ws.id).eq("published", true).order("title"),
  ]);
  return (
    <>
      <section className="mb-10">
        <h1 className="max-w-2xl text-4xl font-black leading-none sm:text-6xl">{brand.tagline || `Brindes com a sua marca, por ${name}`}</h1>
        {brand.intro && <p className="mt-4 max-w-xl text-lg">{brand.intro}</p>}
        <div className="mt-6"><EventCta base={base} /></div>
      </section>
      {!!pages?.length && (
        <ul className="mb-10 divide-y-2 divide-stone-900 border-y-2 border-stone-900">
          {pages.map((p) => <li key={p.slug}><Link className="block py-3 font-semibold" href={`${base}/campanha/${p.slug}`}>{p.title}</Link></li>)}
        </ul>
      )}
      {products.length ? <ProductGrid products={products} base={base} /> : <p>Conte o que precisa e montamos opções para o seu evento.</p>}
    </>
  );
}
