import Link from "next/link";
import type { Product } from "@/modules/site/data";
import { CatalogImage } from "./catalog-image";

export function ProductGrid({ products, base }: { products: Product[]; base: string }) {
  return (
    <ul className="grid grid-cols-2 gap-x-3 gap-y-6 md:grid-cols-3">
      {products.map((p) => (
        <li key={p.id}>
          <Link href={`${base}/produto/${p.slug}`} className="block">
            {p.photos[0]
              ? <CatalogImage path={p.photos[0]} alt={p.name} width={480} height={480} sizes="(min-width: 768px) 33vw, 50vw"
                  className="aspect-square h-auto w-full border-2 border-stone-900 bg-white object-cover" />
              : <span className="flex aspect-square items-center justify-center border-2 border-dashed border-stone-400 text-sm text-stone-600">Sem foto</span>}
            <span className="mt-2 block font-semibold leading-tight">{p.name}</span>
            {p.code && <span className="font-mono text-xs text-stone-600">{p.code}</span>}
          </Link>
        </li>
      ))}
    </ul>
  );
}
export const EventCta = ({ base }: { base: string }) => (
  <Link href={`${base}/cotar`} className="inline-block bg-[var(--brand)] px-5 py-3 font-bold text-white">Quero opções para meu evento</Link>
);
