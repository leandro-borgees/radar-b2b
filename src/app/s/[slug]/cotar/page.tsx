import { randomUUID } from "node:crypto";
import { getSite } from "@/modules/site/data";
import { QuoteForm } from "../quote-form";

export default async function QuotePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  await getSite(slug);
  return (
    <>
      <h1 className="mb-2 text-3xl font-black">Quero opções para meu evento</h1>
      <p className="mb-6">Não precisa saber tudo ainda: quantidade e prazo podem ficar em aberto.</p>
      <QuoteForm slug={slug} idempotencyKey={randomUUID()} />
    </>
  );
}
