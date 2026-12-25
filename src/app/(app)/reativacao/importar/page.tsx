import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Pagination, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { KIND_LABEL, KINDS, type Kind } from "@/modules/reactivation/mapping";
import { uploadFile } from "./actions";

const STATUS: Record<string, string> = { done: "Concluída", failed: "Com falhas", preview: "Prévia" };
type Search = { p?: string; q?: string; situacao?: string; ok?: string; erro?: string };

export default async function Page({ searchParams }: { searchParams: Promise<Search> }) {
  const params = await searchParams;
  const { supabase, workspace } = await requireContext(["owner", "commercial_manager"]);
  const page = Math.max(1, Number(params.p) || 1);
  let query = supabase.from("import_batches").select("id,kind,file_name,total_rows,ok_rows,status,created_at")
    .eq("workspace_id", workspace.id).order("created_at", { ascending: false }).range((page - 1) * 20, page * 20);
  if (params.q) query = query.ilike("file_name", `%${params.q.replace(/[\\%_]/g, "\\$&")}%`);
  if (params.situacao && Object.hasOwn(STATUS, params.situacao)) query = query.eq("status", params.situacao);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (
    <>
      <PageHeader title="Importar histórico" hint="Contas, contatos e pedidos em CSV. Importar não concede permissão de marketing; colunas de opt-in são ignoradas.">
        <Link className={ghostCls} href="/reativacao">Voltar</Link>
      </PageHeader>
      <Flash params={params} />
      <Card title="Novo arquivo">
        <form action={uploadFile} className="grid gap-3 md:grid-cols-3 md:items-end">
          <Field label="Tipo"><select name="kind" className={inputCls}>{KINDS.filter((k) => k !== "protected").map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</select></Field>
          <Field label="Arquivo CSV ou XLSX (até 2000 linhas, 4 MB)"><input type="file" name="file" accept=".csv,.xlsx,text/csv" required className={inputCls} /></Field>
          <button className={buttonCls}>Ver prévia</button>
        </form>
        <p className="mt-3 text-sm text-stone-600">
          Modelos (só o cabeçalho):{" "}
          {KINDS.filter((k) => k !== "protected").map((k) => <a key={k} className="mr-3 underline" href={`/configuracoes/carteira/modelo?tipo=${k}`} download>{KIND_LABEL[k]}</a>)}
          Formate CNPJ/CPF como texto. A carteira do parceiro é importada em{" "}
          <Link className="underline" href="/configuracoes/carteira">Carteira protegida</Link>, nunca aqui.
        </p>
      </Card>
      <h2 className="mb-2 mt-6 font-medium">Histórico</h2>
      <form className="mb-3 flex flex-wrap gap-2">
        <input name="q" defaultValue={params.q} className={inputCls} placeholder="Buscar pelo nome do arquivo" aria-label="Buscar arquivo" />
        <select name="situacao" defaultValue={params.situacao} className={inputCls} aria-label="Situação">
          <option value="">Todas as situações</option>
          {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <button className={ghostCls}>Filtrar</button>
      </form>
      {!data.length ? <Empty>Nenhuma importação.</Empty> : (
        <Table head={["Arquivo", "Tipo", "Linhas", "Situação", "Quando"]}>
          {data.slice(0, 20).map((b) => (
            <tr key={b.id}>
              <td><Link className="underline" href={`/reativacao/importar/${b.id}`}>{b.file_name}</Link></td>
              <td>{KIND_LABEL[b.kind as Kind] ?? b.kind}</td><td>{b.ok_rows}/{b.total_rows}</td>
              <td><Badge tone={b.status === "done" ? "good" : b.status === "failed" ? "bad" : "warn"}>{STATUS[b.status as string]}</Badge></td>
              <td>{date(b.created_at, workspace.timezone)}</td>
            </tr>
          ))}
        </Table>
      )}
      <Pagination page={page} hasNext={data.length > 20}
        base={`/reativacao/importar?${new URLSearchParams({ q: params.q ?? "", situacao: params.situacao ?? "" })}`} />
    </>
  );
}
