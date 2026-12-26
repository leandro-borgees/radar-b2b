import { notFound } from "next/navigation";
import { Flash } from "@/components/ui";
import { brl, date } from "@/lib/format";
import { adminClient } from "@/lib/supabase/admin";
import { loadProposal } from "@/modules/sales/proposal-view";

export const metadata = { title: "Proposta", robots: { index: false, follow: false }, referrer: "same-origin" as const };

const input = "w-full border border-stone-400 bg-white px-3 py-2";

export default async function Proposal({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { token } = await params;
  const p = await loadProposal(adminClient(), token);
  if (p.state === "missing") notFound();
  if (p.state !== "ok") {
    return <main className="mx-auto max-w-lg p-6">{p.state === "closed" ? "Este link expirou ou foi cancelado. Peça um novo ao seu atendimento."
      : "A proposta está sendo atualizada. Volte em instantes."}</main>;
  }
  const { quote, version, items, superseded, expired } = p;
  return (
    <main className="mx-auto max-w-2xl p-4 sm:p-8">
      <Flash params={await searchParams} />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {p.logo && <img src={p.logo} alt="" className="mb-2 h-12 w-auto max-w-48 object-contain" />}
      <p className="text-sm">{p.company}</p>
      <h1 className="text-2xl font-bold">Proposta {quote.number}, versão {version.version}</h1>
      <p className="text-sm text-stone-600">Faturamento: {quote.billed_by}. Válida até {date(version.valid_until)}. Previsão de entrega: {date(version.delivery_estimate)}.</p>
      <ul className="my-6 divide-y divide-stone-300 border-y border-stone-300">
        {items.map((i, n) => (
          <li key={n} className="flex justify-between gap-4 py-3">
            {p.images[n] && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={p.images[n]} alt="" loading="lazy" className="h-16 w-16 shrink-0 border border-stone-300 bg-white object-cover" />
            )}
            <span className="min-w-0 flex-1"><strong>{i.description}</strong>{p.codes[n] && <span className="block text-sm text-stone-600">Código {p.codes[n]}</span>}<span className="block text-sm text-stone-600">{[i.variant, i.engraving].filter(Boolean).join(" · ")}</span>
              <span className="text-sm">{i.quantity} un. × {brl(i.unit_price_cents)} por unidade</span></span>
            <span className="whitespace-nowrap">{brl(i.quantity * i.unit_price_cents)}</span>
          </li>
        ))}
      </ul>
      <p>Subtotal: {brl(p.subtotal)}</p>
      <p>Frete: {brl(version.freight_cents)}</p>
      {version.discount_cents > 0 && <p>Desconto: {brl(version.discount_cents)}</p>}
      <p>Impostos: {p.taxes}</p>
      <p className="text-2xl font-bold">Total: {brl(version.total_cents)}</p>
      {version.scope && <p className="mt-4 whitespace-pre-line">{version.scope}</p>}
      {version.status === "approved" ? <p className="mt-6 bg-emerald-100 p-3">Proposta aprovada.</p>
        : p.declined ? <p className="mt-6 bg-stone-200 p-3">Proposta recusada. Obrigado pelo retorno.</p>
        : version.status === "changes_requested" ? <p className="mt-6 bg-amber-100 p-3">Ajuste solicitado. Aguarde a nova versão.</p>
        : superseded ? <p className="mt-6 bg-amber-100 p-3">Há uma versão mais nova desta proposta. Peça o link atualizado ao seu atendimento.</p>
        : expired ? <p className="mt-6 bg-amber-100 p-3">A validade desta proposta terminou.</p> : (
          <form action="/api/public/proposal" method="post" className="mt-6 space-y-3">
            <input type="hidden" name="token" value={token} />
            <input type="hidden" name="version" value={version.id} />
            <label className="block">Seu nome<input className={input} name="name" required minLength={2} maxLength={120} /></label>
            <label className="block">Comentário (obrigatório para pedir revisão)<textarea className={input} name="comment" maxLength={1000} rows={3} /></label>
            <div className="flex flex-wrap gap-3">
              <button name="decision" value="approved" className="bg-emerald-800 px-4 py-3 font-semibold text-white">Aprovar a versão {version.version}</button>
              <button name="decision" value="changes_requested" className="border border-stone-500 px-4 py-3">Pedir revisão</button>
              <button name="decision" value="declined" className="px-4 py-3 underline">Recusar proposta</button>
            </div>
          </form>
        )}
      <p className="mt-6"><a className="inline-block py-2 underline" href={`/p/${token}/pdf`}>Baixar em PDF</a></p>
      <details className="mt-2">
        <summary className="cursor-pointer py-2 font-semibold">Tirar dúvida</summary>
        <form action="/api/public/proposal/question" method="post" className="mt-2 space-y-3">
          <input type="hidden" name="token" value={token} />
          <label className="block">Seu nome<input className={input} name="name" required minLength={2} maxLength={120} /></label>
          <label className="block">Sua pergunta<textarea className={input} name="question" required minLength={3} maxLength={1000} rows={3} /></label>
          <button className="border border-stone-500 px-4 py-3">Enviar pergunta</button>
        </form>
      </details>
    </main>
  );
}
