import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Flash, ghostCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { brl, date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { COLUMNS, report, UNAVAILABLE, type Material } from "@/modules/materials/service";
import { TYPES } from "@/modules/materials/templates";
import { missingTable } from "@/modules/seasonal/service";
import { approve, create, test, withdraw } from "./actions";

const STATUS = { draft: "Rascunho", published: "Publicado", superseded: "Substituído", revoked: "Revogado" } as const;

export default async function Page({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const params = await searchParams;
  const { supabase, workspace, role } = await requireContext([...COMMERCIAL, "media"]);
  const manager = role === "owner" || role === "commercial_manager";
  const { data, error } = await supabase.from("materials").select(COLUMNS).eq("workspace_id", workspace.id)
    .order("type").order("version", { ascending: false }).limit(200);
  if (error) {
    if (!missingTable(error)) throw new Error(error.message);
    return (<><PageHeader title="Materiais gratuitos" /><Empty>{UNAVAILABLE}</Empty></>);
  }
  const materials = data as Material[];
  // Capturas têm dados de pessoas: só o comercial (o RLS também barra).
  const numbers = role === "media" ? null : await report(supabase, workspace.id);

  return (
    <>
      <PageHeader title="Materiais gratuitos" hint="Feitos só com o catálogo, os kits, o calendário e a marca cadastrados" />
      <Flash params={params} />
      <p className="mb-4 text-sm"><Link className="underline" href="/marketing">Voltar ao marketing</Link></p>
      {manager && (
        <div className="mb-4 flex flex-wrap gap-2">
          {Object.entries(TYPES).map(([type, label]) => (
            <form key={type} action={create}><input type="hidden" name="type" value={type} /><button className={ghostCls}>Gerar: {label}</button></form>
          ))}
        </div>
      )}
      {!materials.length && <Empty>Nenhum material gerado.</Empty>}
      <ul className="mb-4 space-y-2">
        {materials.map((m) => (
          <li key={m.id} className="rounded-lg border border-stone-200 bg-white p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-medium">{m.title} · v{m.version}</h2>
              <Badge tone={m.status === "published" ? "good" : "warn"}>{STATUS[m.status]}</Badge>
            </div>
            <p>Dados de {date(m.as_of)}{m.expires_on && ` · válido até ${date(m.expires_on)}`}</p>
            <p><a className="underline" href={`/marketing/materiais/${m.id}`} target="_blank">Ver PDF</a>
              {m.status === "published" && <> · <a className="underline" href={`/s/${workspace.slug}/material/${m.slug}`} target="_blank">Página de captura</a></>}</p>
            {manager && m.status === "draft" && (
              <form action={approve} className="mt-2 flex flex-wrap items-center gap-3">
                <input type="hidden" name="id" value={m.id} />
                <label className="flex items-center gap-1"><input type="checkbox" name="facts" required />Fatos conferidos</label>
                <label className="flex items-center gap-1"><input type="checkbox" name="brand" required />Marca conferida</label>
                <label className="flex items-center gap-1"><input type="checkbox" name="rights" required />Temos direito de usar o conteúdo</label>
                <button className={buttonCls}>Aprovar e publicar</button>
              </form>
            )}
            {manager && m.status === "published" && (
              <form action={withdraw} className="mt-2"><input type="hidden" name="id" value={m.id} /><button className={ghostCls}>Revogar</button></form>
            )}
          </li>
        ))}
      </ul>
      {numbers && (
        <Card title="Resultados (sem testes; visitas não são medidas)">
          {!numbers.bySlug.length ? <p className="text-sm">Nenhuma captura ainda.</p> : (
            <ul className="space-y-1 text-sm">
              {numbers.bySlug.map((r) => (
                <li key={r.slug}>{r.slug}: {r.captures} captura(s) de {r.contacts} contato(s), {r.delivered} entrega(s), {r.optIns} autorização(ões) de ofertas, {r.leads} lead(s) novo(s), {r.quotes} orçamento(s){manager && `, ${r.orders} pedido(s), ${brl(r.revenueCents)}`}</li>
              ))}
            </ul>
          )}
          {manager && numbers.rows.length > 0 && (
            <details className="mt-3 text-sm">
              <summary>Últimas capturas (marcar testes)</summary>
              <ul className="mt-2 space-y-1">
                {numbers.rows.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-2">
                    <span>{date(r.created_at)} · {r.slug} · {r.origin.utm_campaign ?? r.origin.channel ?? "origem desconhecida"}{r.delivered_at ? " · entregue" : ""}{r.is_test ? " · teste" : ""}</span>
                    {r.opportunity_id && <Link className="underline" href={`/funil/${r.opportunity_id}`}>Ver no funil</Link>}
                    <form action={test}><input type="hidden" name="id" value={r.id} /><input type="hidden" name="test" value={r.is_test ? "0" : "1"} />
                      <button className="underline">{r.is_test ? "Não é teste" : "Marcar como teste"}</button></form>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </Card>
      )}
    </>
  );
}
