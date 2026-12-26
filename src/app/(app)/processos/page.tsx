import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";
import { AUTONOMY, TRIGGER_TYPE } from "@/modules/processes/contract";
import { listProcesses, missingTable } from "@/modules/processes/service";
import { PROCESS_CATALOG } from "@/modules/processes/catalog";
import { create, install } from "./actions";

export default async function Page({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const params = await searchParams;
  const { supabase, workspace, role } = await requireContext(COMMERCIAL);
  const title = <PageHeader title="Processos" hint="Rotinas delegadas aos agentes e às pessoas, com aprovação, histórico e medição." />;
  const probe = await supabase.from("processes").select("id").eq("workspace_id", workspace.id).limit(1);
  if (probe.error && missingTable(probe.error.code)) {
    return <>{title}<Card><p className="text-sm">A central de processos ainda não está disponível neste ambiente (migração 0034 não aplicada).</p></Card></>;
  }
  if (probe.error) throw new Error(probe.error.message);
  const all = await listProcesses(supabase, workspace.id);
  const manage = role === "owner" || role === "commercial_manager";
  return (
    <>
      {title}
      <Flash params={params} />
      {manage && (all.length < PROCESS_CATALOG.length
        || all.some((x) => !x.latest.content.sla && PROCESS_CATALOG.some((c) => c.slug === x.slug))) && (
        <form action={install} className="mb-4"><button className={buttonCls}>Instalar ou completar processos iniciais</button></form>
      )}
      {manage && (
        <form action={create} className="mb-4 grid gap-3 sm:grid-cols-[1fr_2fr_auto] sm:items-end">
          <Field label="Nome do novo processo"><input className={inputCls} name="name" required minLength={3} maxLength={100} /></Field>
          <Field label="Objetivo"><input className={inputCls} name="objective" required minLength={3} maxLength={500} /></Field>
          <button className={ghostCls}>Cadastrar</button>
        </form>
      )}
      {!all.length ? <Empty>Nenhum processo cadastrado.</Empty> : (
        <Table head={["Processo", "Gatilho", "Autonomia", "Situação", "Versão vigente"]}>
          {all.map((p) => {
            const c = (p.live ?? p.latest).content;
            return (
              <tr key={p.id}>
                <td><Link className="underline" href={`/processos/${p.id}`}>{c.name}</Link><p className="text-xs text-stone-600">{c.objective}</p></td>
                <td>{TRIGGER_TYPE[c.trigger.type]}</td><td>{AUTONOMY[c.autonomy]}</td>
                <td><Badge tone={p.state === "active" ? "good" : p.state === "paused" ? "warn" : "neutral"}>
                  {{ active: "Ligado", paused: "Pausado", off: "Desligado" }[p.state]}</Badge></td>
                <td>{p.live ? `v${p.live.number}` : "nenhuma"}</td>
              </tr>
            );
          })}
        </Table>
      )}
    </>
  );
}
