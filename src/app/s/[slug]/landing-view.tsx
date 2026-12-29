import Link from "next/link";
import { date } from "@/lib/format";
import type { Product } from "@/modules/site/data";
import type { Testimonial } from "@/modules/reputation/service";
import type { PublicKit } from "@/modules/site/kit";
import type { Content } from "@/modules/site/landing";
import { CatalogImage } from "./catalog-image";
import { ProductGrid } from "./parts";
import { KitComparison } from "./kit-comparison";
import { QuoteForm } from "./quote-form";

/** A mesma tela serve o público e a prévia (na prévia o formulário não envia). */
export function LandingView(props: {
  content: Content; products: Product[]; base: string; slug: string; page: string; formKey: string;
  variant?: string; versionId?: string; testimonials?: Testimonial[]; preview?: boolean; kits?: PublicKit[]; today?: string; privacyUrl?: string;
}) {
  const { content: c } = props;
  const kits = props.kits ?? [];
  // O destaque é o kit da página; sem ele no ar, os demais só aparecem na comparação.
  const main = kits.find((k) => k.id === c.kit_id);
  return (
    <>
      <h1 className="max-w-3xl text-4xl font-black leading-tight">{c.title}</h1>
      {c.event_date && (!props.today || c.event_date >= props.today) && <p className="mt-3 text-lg font-bold">Data do evento: {date(c.event_date)}</p>}
      {c.body && <p className="mt-4 max-w-2xl whitespace-pre-line text-lg">{c.body}</p>}
      <a href="#cotar" className="mt-5 inline-block bg-[var(--brand)] px-5 py-3 font-bold text-white">{c.cta || "Quero opções para meu evento"}</a>
      {!!c.photos.length && (
        <ul className="mt-8 grid gap-3 sm:grid-cols-2 md:grid-cols-3">
          {c.photos.map((p, i) => (
            <li key={p.path}><CatalogImage path={p.path} alt={p.alt} first={!i} width={640} height={480}
              sizes="(min-width: 768px) 33vw, (min-width: 640px) 50vw, 100vw" className="aspect-[4/3] h-auto w-full object-cover" /></li>
          ))}
        </ul>
      )}
      {c.blocks.map((b, i) => (
        <section key={i} className="mt-8 max-w-2xl">
          <h2 className="text-2xl font-black">{b.heading}</h2>
          {b.body && <p className="mt-2 whitespace-pre-line">{b.body}</p>}
        </section>
      ))}
      {!!props.testimonials?.length && (
        <section className="mt-8 max-w-2xl">
          <h2 className="text-2xl font-black">O que clientes disseram</h2>
          {props.testimonials.map((t) => (
            <figure key={t.id} className="mt-3">
              <blockquote className="whitespace-pre-line">“{t.quote}”</blockquote>
              {t.name && <figcaption className="text-sm font-bold">{t.name}</figcaption>}
            </figure>
          ))}
        </section>
      )}
      {main && (
        <section className="mt-8">
          <h2 className="text-2xl font-black">{main.name}</h2>
          <p className="mt-1">{main.occasion}. Composição por kit; preço e prazo são confirmados na cotação.</p>
          <ul className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-3">
            {main.items.map((i) => (
              <li key={i.slug}>
                <Link href={`${props.base}/produto/${i.slug}`} className="block">
                  {i.photo ? <CatalogImage path={i.photo} alt={i.name} width={480} height={480} sizes="(min-width: 768px) 33vw, 50vw"
                    className="aspect-square h-auto w-full border-2 border-stone-900 bg-white object-cover" />
                    : <span className="flex aspect-square items-center justify-center border-2 border-dashed border-stone-400 text-sm text-stone-600">Sem foto</span>}
                  <span className="mt-2 block font-semibold leading-tight">{i.per_kit} x {i.name}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {kits.length > 1 && <KitComparison kits={kits} base={props.base} />}
      {!!props.products.length && <div className="mt-10"><ProductGrid products={props.products} base={props.base} /></div>}
      <section id="cotar" className="mt-10">
        <h2 className="mb-4 text-2xl font-black">Conte o que você precisa</h2>
        <QuoteForm slug={props.slug} idempotencyKey={props.formKey} page={props.page} variant={props.variant}
          versionId={props.versionId} config={c.form} kits={main || kits.length > 1 ? kits : []} preview={props.preview} privacyUrl={props.privacyUrl} />
      </section>
    </>
  );
}
