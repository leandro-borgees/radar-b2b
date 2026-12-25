import { notFound } from "next/navigation";
import { buttonCls, Card, Empty, Flash, PageHeader, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { runNow } from "../../actions";
import { Tabs } from "../../parts";
import { SourceForm } from "../form";

// Vale também para as ações desta tela, que podem demorar.
export const maxDuration = 300;

const STATUS: Record<string, string> = { ok: "Concluída", error: "Erro", running: "Em andamento" };

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { id } = await params;
  const { supabase, workspace, role } = await requireContext(COMMERCIAL);
  const { data: source } = await supabase.from("event_sources").select("*").eq("workspace_id", workspace.id).eq("id", id).maybeSingle();
  if (!source) notFound();
  const { data: runs, error } = await supabase.from("source_runs").select("id,started_at,status,stats,error")
    .eq("workspace_id", workspace.id).eq("source_id", id).order("started_at", { ascending: false }).limit(20);
  if (error) throw new Error(error.message);
  return (
    <>
      <PageHeader title={source.name} hint={`Próxima execução: ${date(source.next_run_at, workspace.timezone)}`}>
        {source.collection_allowed && <form action={runNow}><input type="hidden" name="id" value={id} /><button className={buttonCls}>Coletar agora</button></form>}
      </PageHeader>
      <Tabs />
      <Flash params={await searchParams} />
      {source.last_error && <p className="mb-3 text-sm text-red-900">Último erro: {source.last_error}</p>}
      <Card title="Últimas execuções">
        {!runs.length ? <Empty>Nenhuma execução.</Empty> : (
          <Table head={["Início", "Situação", "Resultado"]}>
            {runs.map((r) => (
              <tr key={r.id}>
                <td>{date(r.started_at, workspace.timezone)}</td>
                <td>{STATUS[r.status]}</td>
                <td>{r.error ?? Object.entries(r.stats as Record<string, number | string>).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join(", ")}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {(role === "owner" || role === "commercial_manager") && <div className="mt-4"><Card title="Configuração"><SourceForm source={source} /></Card></div>}
    </>
  );
}
