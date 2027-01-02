import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Flash, ghostCls, inputCls, PageHeader, Pagination, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { brl, date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { likeTerm, PAGE_SIZE, pageOf } from "@/modules/sales/db";
import { createQuote } from "./actions";

type Version = { version: number; status: string; total_cents: number };
const STATUS: Record<string, string> = {
  draft: "Rascunho", published: "Aguardando cliente", superseded: "Substituída", approved: "Aprovada", changes_requested: "Ajuste pedido",
};

export default async function Quotes({ searchParams }: { searchParams: Promise<{ q?: string; estado?: string; p?: string; pp?: string; ok?: string; erro?: string }> }) {
  const { supabase, workspace, role } = await requireContext([...COMMERCIAL, "finance"]);
  const sp = await searchParams;
  const page = pageOf(sp.p), requestPage = pageOf(sp.pp);
  const commercial = role !== "finance";

  let quotes = supabase.from("quotes")
    .select(`id,number,billed_by,opportunities!inner(title),quote_versions${sp.estado ? "!inner" : ""}(version,status,total_cents)`)
    .eq("workspace_id", workspace.id).order("number", { ascending: false }).range((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  if (sp.q) quotes = quotes.ilike("opportunities.title", likeTerm(sp.q));
  if (sp.estado) quotes = quotes.eq("quote_versions.status", sp.estado);

  let requests = supabase.from("quote_requests").select("id,protocol,name,company_name,created_at,opportunity_id,whatsapp_clicked_at")
    .eq("workspace_id", workspace.id).order("created_at", { ascending: false }).range((requestPage - 1) * PAGE_SIZE, requestPage * PAGE_SIZE);
  if (sp.q) requests = requests.ilike("name", likeTerm(sp.q));

  const [{ data: list, error }, { data: incoming }, { data: opportunities }] = await Promise.all([
    quotes, requests,
    supabase.from("opportunities").select("id,title").eq("workspace_id", workspace.id).order("created_at", { ascending: false }).limit(100),
  ]);
  if (error) throw new Error(error.message);
  const base = `/cotacoes?q=${encodeURIComponent(sp.q ?? "")}&estado=${encodeURIComponent(sp.estado ?? "")}`;

  return (
    <>
      <PageHeader title="Cotações e propostas">
        {commercial && <Link className={ghostCls} href="/cotacoes/gerar">Gerar opções por briefing</Link>}
        {role !== "sales" && <Link className={ghostCls} href="/cotacoes/financeiro">Financeiro</Link>}
      </PageHeader>
      <Flash params={sp} />
      <form className="mb-4 flex flex-wrap gap-2">
        <input className={`${inputCls} max-w-xs`} name="q" defaultValue={sp.q} placeholder="Buscar por oportunidade ou nome" aria-label="Buscar" />
        <select className={`${inputCls} max-w-xs`} name="estado" defaultValue={sp.estado} aria-label="Situação">
          <option value="">Todas as situações</option><option value="draft">Com rascunho</option><option value="published">Aguardando cliente</option>
          <option value="approved">Aprovadas</option><option value="changes_requested">Ajuste pedido</option>
        </select>
        <button className={ghostCls}>Filtrar</button>
      </form>
      {commercial && (
        <details className="mb-4">
          <summary className="cursor-pointer text-sm font-semibold text-ink">+ Novo orçamento</summary>
          <div className="mt-3"><Card>
            <form action={createQuote} className="flex flex-wrap gap-2">
              <select className={`${inputCls} max-w-md`} name="opportunity_id" required aria-label="Oportunidade">
                <option value="">Oportunidade</option>{opportunities?.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
              </select>
              <input className={`${inputCls} max-w-xs`} name="billed_by" required defaultValue={workspace.name} aria-label="Quem fatura" />
              <button className={buttonCls}>Criar</button>
            </form>
          </Card></div>
        </details>
      )}
      <h2 className="mb-2 font-medium">Orçamentos</h2>
      {!list?.length ? <Empty>Nenhum orçamento.</Empty> : (
        <Table head={["Número", "Oportunidade", "Versão", "Total", "Situação"]}>
          {list.slice(0, PAGE_SIZE).map((q) => {
            const last = [...(q.quote_versions as Version[])].sort((a, b) => b.version - a.version)[0];
            return (
              <tr key={q.id}>
                <td><Link className="underline" href={`/cotacoes/${q.id}`}>{q.number}</Link></td>
                <td>{(q.opportunities as unknown as { title: string }).title}</td>
                <td>{last?.version ?? "—"}</td><td>{last ? brl(last.total_cents) : "—"}</td>
                <td>{last && <Badge tone={last.status === "approved" ? "good" : "neutral"}>{STATUS[last.status]}</Badge>}</td>
              </tr>
            );
          })}
        </Table>
      )}
      <Pagination page={page} hasNext={(list?.length ?? 0) > PAGE_SIZE} base={`${base}&pp=${requestPage}`} />
      {commercial && (
        <>
          <h2 className="mb-2 mt-8 font-medium">Pedidos recebidos pelo site</h2>
          {!incoming?.length ? <Empty>Nenhum pedido.</Empty> : (
            <Table head={["Protocolo", "Quem", "Recebido em", "Sinais"]}>
              {incoming.slice(0, PAGE_SIZE).map((r) => (
                <tr key={r.id}>
                  <td><Link className="underline" href={`/cotacoes/pedido/${r.id}`}>{r.protocol}</Link></td>
                  <td>{[r.name, r.company_name].filter(Boolean).join(", ")}</td><td>{date(r.created_at, workspace.timezone)}</td>
                  <td>{r.whatsapp_clicked_at && <Badge>Clicou no WhatsApp</Badge>} {!r.opportunity_id && <Badge tone="warn">Sem oportunidade</Badge>}</td>
                </tr>
              ))}
            </Table>
          )}
          <nav aria-label="Paginação dos pedidos" className="mt-3 flex gap-2">
            {requestPage > 1 && <Link className={ghostCls} href={`${base}&pp=${requestPage - 1}`}>Anterior</Link>}
            {(incoming?.length ?? 0) > PAGE_SIZE && <Link className={ghostCls} href={`${base}&pp=${requestPage + 1}`}>Próxima</Link>}
          </nav>
        </>
      )}
    </>
  );
}
