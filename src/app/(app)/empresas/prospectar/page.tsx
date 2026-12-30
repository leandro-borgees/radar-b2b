import Link from "next/link";
import { Empty, ghostCls, PageHeader, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";
import { pitchFor } from "@/modules/prospecting/pitch";
import { dismiss, markReviewed } from "./actions";

export default async function ProspectarPage() {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const { data, error } = await supabase.from("companies")
    .select("id,name,city,state,prospect_score,prospect_found_at,prospect_segment")
    .eq("workspace_id", workspace.id).eq("prospect_status", "new")
    .order("prospect_score", { ascending: false }).order("prospect_found_at", { ascending: false });
  const rows = data ?? [];
  return (
    <div className="space-y-6">
      <PageHeader title="Empresas para prospectar"
        hint="Achadas automaticamente pela varredura diária por ramo, UF e cidade. Revise ou descarte cada uma." />
      {error ? <Empty>Não foi possível carregar a fila.</Empty>
        : !rows.length ? <Empty>Nenhuma empresa nova no momento.</Empty> : (
          <Table head={["Empresa", "Cidade", "Prioridade", "Argumento e mensagem sugerida", "Ação"]}>
            {rows.map((c) => {
              const pitch = pitchFor(c.prospect_segment);
              return (
                <tr key={c.id}>
                  <td><Link className="font-medium underline" href={`/empresas/${c.id}`}>{c.name}</Link></td>
                  <td>{[c.city, c.state].filter(Boolean).join("/") || "—"}</td>
                  <td>{c.prospect_score ?? "—"}</td>
                  <td>
                    {pitch ? (
                      <details>
                        <summary className="cursor-pointer text-ink underline">{pitch.argument}</summary>
                        <p className="mt-1 text-sm text-muted">Opções: {pitch.options.join(" / ")}</p>
                        <textarea readOnly className="mt-1 w-full rounded-control border border-line bg-bg2 p-2 text-sm text-ink" rows={3}
                          value={pitch.message(c.name)} />
                      </details>
                    ) : "—"}
                  </td>
                  <td className="flex gap-2">
                    <form action={markReviewed}><input type="hidden" name="id" value={c.id} /><button className={ghostCls}>Revisada</button></form>
                    <form action={dismiss}><input type="hidden" name="id" value={c.id} /><button className={ghostCls}>Descartar</button></form>
                  </td>
                </tr>
              );
            })}
          </Table>
        )}
    </div>
  );
}
