import { Badge, buttonCls, Empty, Flash, ghostCls, PageHeader, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { adminClient } from "@/lib/supabase/admin";
import { canOfferRetry, KIND_LABEL, safeError } from "@/modules/maintenance/retry";
import { Back } from "../back";
import { cancelJob, retryJob } from "./actions";

const LIMIT = 100;

export default async function Page({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { workspace } = await requireContext(["owner"]);
  const params = await searchParams;
  // Sem payload na consulta: ele pode conter dados de clientes.
  const list = (status: "failed" | "pending") => adminClient().from("jobs")
    .select("id,kind,status,attempts,max_attempts,run_at,created_at,last_error")
    .eq("workspace_id", workspace.id).eq("status", status)
    .order("run_at", { ascending: status === "pending" }).limit(LIMIT);
  const [failed, pending] = await Promise.all([list("failed"), list("pending")]);
  const rows = [...(failed.data ?? []), ...(pending.data ?? [])];
  return (
    <>
      <PageHeader title="Tarefas em segundo plano" hint={`Falhas e pendências (até ${LIMIT} de cada)`}><Back /></PageHeader>
      <Flash params={params} />
      <p className="mb-4 text-sm text-stone-600">
        Reprocessar executa o job assim que possível: uma mensagem agendada sai agora, não no horário original.
        Cancelar descarta só este job; não altera sequências nem conversões, e o sistema pode criar um novo depois.
        Conversões não têm reprocessamento manual, para evitar duplicidade: o agendador repete as que são seguras.
      </p>
      {failed.error || pending.error ? <Empty>Não foi possível carregar as tarefas.</Empty>
        : !rows.length ? <Empty>Nenhuma tarefa falha ou pendente.</Empty> : (
          <Table head={["Tarefa", "Situação", "Tentativas", "Criada", "Execução", "Último erro", "Ações"]}>
            {rows.map((job) => (
              <tr key={job.id}>
                <td>{KIND_LABEL[job.kind] ?? job.kind} <span className="text-xs text-stone-500">{job.id.slice(0, 8)}</span></td>
                <td>{job.status === "failed" ? <Badge tone="bad">Falhou</Badge> : <Badge tone="warn">Pendente</Badge>}</td>
                <td>{job.attempts}/{job.max_attempts}</td>
                <td className="whitespace-nowrap">{date(job.created_at, workspace.timezone)}</td>
                <td className="whitespace-nowrap">{date(job.run_at, workspace.timezone)}</td>
                <td className="max-w-xs break-words text-xs">{safeError(job.last_error)}</td>
                <td>
                  {job.status === "failed" && (
                    <div className="flex gap-2">
                      {canOfferRetry(job.kind) && (
                        <form action={retryJob}><input type="hidden" name="id" value={job.id} /><button className={buttonCls}>Reprocessar</button></form>
                      )}
                      <form action={cancelJob}><input type="hidden" name="id" value={job.id} /><button className={ghostCls}>Cancelar</button></form>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </Table>
        )}
    </>
  );
}
