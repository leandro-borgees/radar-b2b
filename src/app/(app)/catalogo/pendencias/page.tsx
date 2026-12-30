import Link from "next/link";
import { Badge, Card, Empty, Flash, ghostCls, inputCls, PageHeader, Pagination, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";
import { loadCatalog } from "@/modules/kits/catalog";
import { GAPS, gaps, IMPORT_HEADER, type Gap } from "@/modules/kits/enrich";
import { PAGE_SIZE, pageOf } from "@/modules/sales/db";
import { ImportForm } from "./import-form";

export default async function Pending({ searchParams }: { searchParams: Promise<{ q?: string; falta?: string; p?: string; ok?: string; erro?: string }> }) {
  const { supabase, workspace, role } = await requireContext(COMMERCIAL);
  const sp = await searchParams;
  const page = pageOf(sp.p);
  const canWrite = role === "owner" || role === "commercial_manager";
  const products = await loadCatalog(supabase, workspace.id);
  const all = products.map((p) => ({ p, missing: gaps(p) })).filter((x) => x.missing.length);
  const q = (sp.q ?? "").trim().toLowerCase();
  const list = all.filter((x) => (!q || `${x.p.name} ${x.p.code ?? ""}`.toLowerCase().includes(q)) && (!sp.falta || x.missing.includes(sp.falta as Gap)));
  return (
    <>
      <PageHeader title="Pendências do catálogo" hint={`${all.length} de ${products.length} produto(s) com dados faltando.`}>
        <Link className={ghostCls} href="/catalogo">Voltar ao catálogo</Link>
      </PageHeader>
      <Flash params={sp} />
      <form className="mb-4 flex flex-wrap gap-2">
        <input className={`${inputCls} max-w-xs`} name="q" defaultValue={sp.q} placeholder="Nome ou código" aria-label="Buscar" />
        <select className={`${inputCls} max-w-xs`} name="falta" defaultValue={sp.falta} aria-label="Pendência">
          <option value="">Todas as pendências</option>
          {Object.entries(GAPS).map(([k, v]) => <option key={k} value={k}>{v} ({all.filter((x) => x.missing.includes(k as Gap)).length})</option>)}
        </select>
        <button className={ghostCls}>Filtrar</button>
      </form>
      {canWrite && (
        <details className="mb-4">
          <summary className="cursor-pointer text-sm font-semibold text-ink">+ Importar dados (CSV ou XLSX)</summary>
          <div className="mt-3"><Card>
            <p className="mb-2 text-sm text-muted">Atualiza produtos existentes pelo código. Célula vazia não altera nada. Faixas no formato 50:12,00; 100:10,50.{" "}
              <a className="underline" download="modelo-catalogo.csv" href={`data:text/csv;charset=utf-8,${encodeURIComponent(IMPORT_HEADER)}`}>Baixar modelo</a></p>
            <ImportForm />
          </Card></div>
        </details>
      )}
      {!list.length ? <Empty>{products.length ? "Nenhuma pendência com este filtro." : "Nenhum produto cadastrado."}</Empty> : (
        <Table head={["Produto", "Código", "O que falta"]}>
          {list.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(({ p, missing }) => (
            <tr key={p.id}>
              <td>{canWrite ? <Link className="underline" href={`/catalogo/${p.id}`}>{p.name}</Link> : p.name}</td>
              <td>{p.code ?? "não informado"}</td>
              <td className="space-x-1">{missing.map((g) => <Badge key={g} tone="warn">{GAPS[g]}</Badge>)}</td>
            </tr>
          ))}
        </Table>
      )}
      <Pagination page={page} hasNext={list.length > page * PAGE_SIZE} base={`/catalogo/pendencias?q=${encodeURIComponent(sp.q ?? "")}&falta=${encodeURIComponent(sp.falta ?? "")}`} />
    </>
  );
}
