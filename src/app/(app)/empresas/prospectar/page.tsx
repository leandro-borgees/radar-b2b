import Link from "next/link";
import { Empty, ghostCls, PageHeader, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";
import { dismiss, markReviewed } from "./actions";

export default async function ProspectarPage() {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const { data, error } = await supabase.from("companies")
    .select("id,name,city,state,prospect_score,prospect_found_at")
    .eq("workspace_id", workspace.id).eq("prospect_status", "new")
    .order("prospect_score", { ascending: false }).order("prospect_found_at", { ascending: false });
  const rows = data ?? [];
  return (
    <div className="space-y-6">
      <PageHeader title="Empresas para prospectar"
        hint="Achadas automaticamente pela varredura diária de CNAE/UF/cidade. Revise ou descarte cada uma." />
      {error ? <Empty>Não foi possível carregar a fila.</Empty>
        : !rows.length ? <Empty>Nenhuma empresa nova no momento.</Empty> : (
          <Table head={["Empresa", "Cidade", "Prioridade", "Achada em", "Ação"]}>
            {rows.map((c) => (
              <tr key={c.id}>
                <td><Link className="font-medium underline" href={`/empresas/${c.id}`}>{c.name}</Link></td>
                <td>{[c.city, c.state].filter(Boolean).join("/") || "—"}</td>
                <td>{c.prospect_score ?? "—"}</td>
                <td>{c.prospect_found_at ? new Date(c.prospect_found_at).toLocaleDateString("pt-BR") : "—"}</td>
                <td className="flex gap-2">
                  <form action={markReviewed}><input type="hidden" name="id" value={c.id} /><button className={ghostCls}>Revisada</button></form>
                  <form action={dismiss}><input type="hidden" name="id" value={c.id} /><button className={ghostCls}>Descartar</button></form>
                </td>
              </tr>
            ))}
          </Table>
        )}
    </div>
  );
}
