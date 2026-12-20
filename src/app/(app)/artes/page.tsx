import Link from "next/link";
import { Badge, Empty, ghostCls, inputCls, PageHeader, Pagination, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";
import { PAGE_SIZE, pageOf } from "@/modules/sales/db";

const STATUS: Record<string, string> = { pending: "Pendente", approved: "Aprovada", changes_requested: "Ajuste pedido", superseded: "Substituída" };

export default async function Arts({ searchParams }: { searchParams: Promise<{ numero?: string; estado?: string; p?: string }> }) {
  const { supabase, workspace, role } = await requireContext([...COMMERCIAL, "production"]);
  const sp = await searchParams;
  const page = pageOf(sp.p);
  const estado = sp.estado || "";
  let query = supabase.from("art_versions").select("id,quote_id,version,status").eq("workspace_id", workspace.id)
    .order("created_at", { ascending: false }).range((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  query = estado ? query.eq("status", estado) : query.neq("status", "superseded");
  // Produção não lê orçamentos; número só aparece para quem tem acesso.
  const { data: quotes } = await supabase.from("quotes").select("id,number").eq("workspace_id", workspace.id).order("number", { ascending: false }).limit(200);
  if (sp.numero) query = query.eq("quote_id", quotes?.find((q) => String(q.number) === sp.numero)?.id ?? "00000000-0000-0000-0000-000000000000");
  const { data: arts, error } = await query;
  if (error) throw new Error(error.message);
  const canUpload = role !== "production";
  return (
    <>
      <PageHeader title="Artes" />
      <form className="mb-4 flex flex-wrap gap-2">
        <input className={`${inputCls} max-w-48`} name="numero" defaultValue={sp.numero} placeholder="Nº do orçamento" aria-label="Número do orçamento" />
        <select className={`${inputCls} max-w-xs`} name="estado" defaultValue={estado} aria-label="Situação">
          <option value="">Vigentes</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <button className={ghostCls}>Filtrar</button>
      </form>
      {canUpload && !!quotes?.length && (
        <details className="mb-4 text-sm"><summary className="cursor-pointer">Enviar arte para um orçamento</summary>
          <ul className="mt-2 flex flex-wrap gap-2">{quotes.slice(0, 40).map((q) => <li key={q.id}><Link className={ghostCls} href={`/artes/${q.id}`}>Orçamento {q.number}</Link></li>)}</ul>
        </details>
      )}
      {!arts?.length ? <Empty>Nenhuma arte.</Empty> : (
        <Table head={["Orçamento", "Versão", "Situação", "Arquivo"]}>
          {arts.slice(0, PAGE_SIZE).map((a) => {
            const number = quotes?.find((q) => q.id === a.quote_id)?.number;
            return (
              <tr key={a.id}>
                <td>{canUpload ? <Link className="underline" href={`/artes/${a.quote_id}`}>{number ?? "abrir"}</Link> : (number ?? "—")}</td>
                <td>{a.version}</td><td><Badge tone={a.status === "approved" ? "good" : "neutral"}>{STATUS[a.status]}</Badge></td>
                <td><Link className="underline" href={`/artes/arquivo/${a.id}`} prefetch={false}>Abrir</Link></td>
              </tr>
            );
          })}
        </Table>
      )}
      <Pagination page={page} hasNext={(arts?.length ?? 0) > PAGE_SIZE} base={`/artes?numero=${encodeURIComponent(sp.numero ?? "")}&estado=${encodeURIComponent(estado)}`} />
    </>
  );
}
