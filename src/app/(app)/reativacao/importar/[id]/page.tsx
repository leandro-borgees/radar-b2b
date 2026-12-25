import Link from "next/link";
import { notFound } from "next/navigation";
import { buttonCls, Card, Field, Flash, ghostCls, inputCls, PageHeader, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { FIELDS, KIND_LABEL, validateRows, type Kind, type Mapping, type RowError } from "@/modules/reactivation/mapping";
import { confirmImport, saveMapping } from "../actions";

// Vale também para as ações desta tela, que podem demorar.
export const maxDuration = 300;

export default async function Page({ params, searchParams }:
  { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const [{ id }, flash] = [await params, await searchParams];
  const { supabase, workspace } = await requireContext(["owner", "commercial_manager"]);
  const { data: batch } = await supabase.from("import_batches").select("id,kind,file_name,status,mapping,errors,ok_rows,total_rows")
    .eq("workspace_id", workspace.id).eq("id", id).maybeSingle();
  if (!batch) notFound();
  const kind = batch.kind as Kind;
  const stored = batch.mapping as { columns: Mapping; header?: string[]; rows?: string[][]; partnerId?: string | null };
  const partner = kind === "protected" && stored.partnerId
    ? (await supabase.from("partners").select("name").eq("workspace_id", workspace.id).eq("id", stored.partnerId).maybeSingle()).data : null;
  const preview = batch.status === "preview" && stored.rows && stored.header
    ? { columns: stored.columns, header: stored.header, rows: stored.rows } : null;
  const checked = preview ? validateRows(kind, preview.rows, preview.columns) : null;
  const errors = checked?.errors ?? (batch.errors as RowError[]);
  return (
    <>
      <PageHeader title={batch.file_name} hint={`${KIND_LABEL[kind]}: ${batch.total_rows} linhas${kind === "protected" ? `, parceiro: ${partner?.name ?? "nenhum"}` : ""}`}>
        <Link className={ghostCls} href={kind === "protected" ? "/configuracoes/carteira" : "/reativacao/importar"}>Voltar</Link>
      </PageHeader>
      <Flash params={flash} />
      {kind === "protected" && errors.length > 0 && (
        <p role="alert" className="mb-4 rounded-md bg-amber-100 p-3 text-sm text-amber-900">As linhas com erro NÃO ficam protegidas. Corrija a planilha e envie novamente.</p>
      )}
      {preview && checked ? (
        <div className="space-y-4">
          <Card title="Mapeamento de colunas">
            <form action={saveMapping} className="grid gap-3 md:grid-cols-3">
              <input type="hidden" name="batch" value={batch.id} />
              {FIELDS[kind].map((f) => (
                <Field key={f.key} label={f.label + (f.required ? " *" : "")}>
                  <select name={`col_${f.key}`} defaultValue={preview.columns[f.key] ?? ""} className={inputCls}>
                    <option value="">Não importar</option>
                    {preview.header.map((h, i) => <option key={i} value={i}>{h || `Coluna ${i + 1}`}</option>)}
                  </select>
                </Field>
              ))}
              <button className={ghostCls}>Atualizar prévia</button>
            </form>
          </Card>
          <Card title={`Prévia: ${checked.rows.length} válidas, ${checked.errors.length} com erro`}>
            <Table head={preview.header}>
              {preview.rows.slice(0, 10).map((r, i) => <tr key={i}>{preview.header.map((_, j) => <td key={j}>{r[j]}</td>)}</tr>)}
            </Table>
            <form action={confirmImport} className="mt-3">
              <input type="hidden" name="batch" value={batch.id} />
              <button className={buttonCls} disabled={!checked.rows.length}>Importar {checked.rows.length} linhas válidas</button>
            </form>
          </Card>
        </div>
      ) : <p className="text-sm">{batch.ok_rows} de {batch.total_rows} linhas importadas.</p>}
      {errors.length > 0 && (
        <div className="mt-4">
          <h2 className="mb-2 font-medium">Erros por linha {errors.length > 100 && "(primeiros 100)"}</h2>
          <Table head={["Linha", "Erro"]}>{errors.slice(0, 100).map((e, i) => <tr key={i}><td>{e.line}</td><td>{e.message}</td></tr>)}</Table>
        </div>
      )}
    </>
  );
}
