import { notFound } from "next/navigation";
import { Flash } from "@/components/ui";
import { brl, date, today } from "@/lib/format";
import { adminClient } from "@/lib/supabase/admin";
import { PUBLIC_VERSION_COLUMNS, publicItems } from "@/modules/sales/pricing";
import { readLink } from "@/modules/sales/proposal-link";
import { isDeclined } from "@/modules/sales/proposal-public";

export const metadata = { title: "Proposta", robots: { index: false, follow: false }, referrer: "same-origin" as const };

const input = "w-full border border-stone-400 bg-white px-3 py-2";

export default async function Proposal({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { token } = await params;
  const db = adminClient();
  const link = await readLink(db, token);
  if (!link) notFound();
  if (link.revoked_at || new Date(link.expires_at) <= new Date()) {
    return <main className="mx-auto max-w-lg p-6">Este link expirou ou foi cancelado. Peça um novo ao seu atendimento.</main>;
  }
  const [{ data: quote }, { data: newest }, { data: ws }] = await Promise.all([
    db.from("quotes").select("number,billed_by").eq("workspace_id", link.workspace_id).eq("id", link.quote_id).single(),
    db.from("quote_versions").select(PUBLIC_VERSION_COLUMNS).eq("workspace_id", link.workspace_id).eq("quote_id", link.quote_id)
      .in("status", ["published", "approved", "changes_requested"]).order("version", { ascending: false }).limit(1).maybeSingle(),
    db.from("workspaces").select("name,timezone").eq("id", link.workspace_id).single(),
  ]);
  // Versão fixa do link; sem ela (link antigo), vale a mais nova.
  const { data: version } = link.quote_version_id && link.quote_version_id !== newest?.id
    ? await db.from("quote_versions").select(PUBLIC_VERSION_COLUMNS).eq("workspace_id", link.workspace_id).eq("id", link.quote_version_id).maybeSingle()
    : { data: newest };
  const superseded = !!version && version.id !== newest?.id;
  if (!quote || !version || !ws) return <main className="mx-auto max-w-lg p-6">A proposta está sendo atualizada. Volte em instantes.</main>;
  const items = publicItems(version.items);
  const { data: decision } = version.status === "changes_requested"
    ? await db.from("proposal_decisions").select("comment").eq("workspace_id", link.workspace_id).eq("quote_version_id", version.id).maybeSingle()
    : { data: null };
  const expired = version.valid_until < today(ws.timezone);
  return (
    <main className="mx-auto max-w-2xl p-4 sm:p-8">
      <Flash params={await searchParams} />
      <p className="text-sm">{ws.name}</p>
      <h1 className="text-2xl font-bold">Proposta {quote.number}, versão {version.version}</h1>
      <p className="text-sm text-stone-600">Faturamento: {quote.billed_by}. Válida até {date(version.valid_until)}. Previsão de entrega: {date(version.delivery_estimate)}.</p>
      <ul className="my-6 divide-y divide-stone-300 border-y border-stone-300">
        {items.map((i, n) => (
          <li key={n} className="flex justify-between gap-4 py-3">
            <span><strong>{i.description}</strong><span className="block text-sm text-stone-600">{[i.variant, i.engraving].filter(Boolean).join(" · ")}</span>
              <span className="text-sm">{i.quantity} × {brl(i.unit_price_cents)}</span></span>
            <span className="whitespace-nowrap">{brl(i.quantity * i.unit_price_cents)}</span>
          </li>
        ))}
      </ul>
      <p>Frete: {brl(version.freight_cents)}</p>
      {version.discount_cents > 0 && <p>Desconto: {brl(version.discount_cents)}</p>}
      <p className="text-2xl font-bold">Total: {brl(version.total_cents)}</p>
      {version.scope && <p className="mt-4 whitespace-pre-line">{version.scope}</p>}
      {version.status === "approved" ? <p className="mt-6 bg-emerald-100 p-3">Proposta aprovada.</p>
        : isDeclined(decision?.comment) ? <p className="mt-6 bg-stone-200 p-3">Proposta recusada. Obrigado pelo retorno.</p>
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
    </main>
  );
}
