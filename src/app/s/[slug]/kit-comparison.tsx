import Link from "next/link";
import type { PublicKit } from "@/modules/site/kit";
import { CatalogImage } from "./catalog-image";

/** Kits lado a lado: só composição. Sem preço, custo ou margem. */
export function KitComparison({ kits, base }: { kits: PublicKit[]; base: string }) {
  const products = [...new Map(kits.flatMap((k) => k.items).map((i) => [i.slug, i])).values()];
  return (
    <section className="mt-8">
      <h2 id="comparar-kits" className="text-2xl font-black">Compare os kits</h2>
      {/* Rolagem lateral no celular: a região precisa ser alcançável pelo teclado. */}
      <div tabIndex={0} role="group" aria-labelledby="comparar-kits" className="mt-3 overflow-x-auto border-2 border-stone-900 bg-white">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Composição de cada kit: unidades de cada produto por kit</caption>
          <thead>
            <tr>
              <th scope="col" className="p-3">Produto</th>
              {kits.map((k) => <th scope="col" key={k.id} className="p-3 align-top">{k.name}<span className="block font-normal">{k.occasion}</span></th>)}
            </tr>
          </thead>
          <tbody>
            {products.map((p) => (
              <tr key={p.slug} className="border-t border-stone-300">
                <th scope="row" className="p-3 font-semibold">
                  <Link href={`${base}/produto/${p.slug}`} className="flex items-center gap-3">
                    {p.photo && <CatalogImage path={p.photo} alt="" width={64} height={64} sizes="64px" className="h-16 w-16 shrink-0 object-cover" />}
                    <span>{p.name}</span>
                  </Link>
                </th>
                {kits.map((k) => {
                  const item = k.items.find((i) => i.slug === p.slug);
                  return (
                    <td key={k.id} className="p-3">
                      {item ? <strong>{item.per_kit} un.</strong> : <><span aria-hidden="true">—</span><span className="sr-only">não incluído</span></>}
                    </td>
                  );
                })}
              </tr>
            ))}
            <tr className="border-t-2 border-stone-900">
              <th scope="row" className="p-3">Unidades por kit</th>
              {kits.map((k) => <td key={k.id} className="p-3">{k.items.reduce((s, i) => s + i.per_kit, 0)}</td>)}
            </tr>
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-sm">Preço e prazo são confirmados na cotação.</p>
    </section>
  );
}
