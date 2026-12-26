import { date } from "@/lib/format";
import { catalogUrl, type Product } from "@/modules/site/data";
import type { Testimonial } from "@/modules/reputation/service";
import type { Content } from "@/modules/site/landing";
import { ProductGrid } from "./parts";
import { QuoteForm } from "./quote-form";

/** A mesma tela serve o público e a prévia (na prévia o formulário não envia). */
export function LandingView(props: {
  content: Content; products: Product[]; base: string; slug: string; page: string; formKey: string;
  variant?: string; versionId?: string; testimonials?: Testimonial[]; preview?: boolean; today?: string; privacyUrl?: string;
}) {
  const { content: c } = props;
  return (
    <>
      <h1 className="max-w-3xl text-4xl font-black leading-tight">{c.title}</h1>
      {c.event_date && (!props.today || c.event_date >= props.today) && <p className="mt-3 text-lg font-bold">Data do evento: {date(c.event_date)}</p>}
      {c.body && <p className="mt-4 max-w-2xl whitespace-pre-line text-lg">{c.body}</p>}
      <a href="#cotar" className="mt-5 inline-block bg-[var(--brand)] px-5 py-3 font-bold text-white">{c.cta || "Quero opções para meu evento"}</a>
      {!!c.photos.length && (
        <ul className="mt-8 grid gap-3 sm:grid-cols-2 md:grid-cols-3">
          {c.photos.map((p, i) => (
            // eslint-disable-next-line @next/next/no-img-element
            <li key={p.path}><img src={catalogUrl(p.path)} alt={p.alt} loading={i ? "lazy" : "eager"} decoding="async" className="aspect-[4/3] w-full object-cover" /></li>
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
      {!!props.products.length && <div className="mt-10"><ProductGrid products={props.products} base={props.base} /></div>}
      <section id="cotar" className="mt-10">
        <h2 className="mb-4 text-2xl font-black">Conte o que você precisa</h2>
        <QuoteForm slug={props.slug} idempotencyKey={props.formKey} page={props.page} variant={props.variant}
          versionId={props.versionId} config={c.form} preview={props.preview} privacyUrl={props.privacyUrl} />
      </section>
    </>
  );
}
