import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { adminClient } from "@/lib/supabase/admin";
import { COMMERCIAL } from "@/lib/roles";
import { AUTONOMY, TRIGGER_TYPE } from "@/modules/processes/contract";
import { listProcesses, missingTable } from "@/modules/processes/service";
import { PROCESS_CATALOG } from "@/modules/processes/catalog";
import { operationalReturn } from "@/modules/processes/returns";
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
  const back = all.length ? await operationalReturn(adminClient(), workspace.id, all) : null;
  const percent = (v: number | null) => (v === null ? "não informado" : `${Math.round(v * 100)}%`);
  const minutes = (v: number | null) => (v === null ? "não informado" : `${Math.round(v)} min`);
  return (
    <>
      {title}
      <Flash params={params} />
      {manage && (all.length < PROCESS_CATALOG.length
        || all.some((x) => (!x.latest.content.sla || !x.latest.content.volume) && PROCESS_CATALOG.some((c) => c.slug === x.slug))) && (
        <form action={install} className="mb-4"><button className={buttonCls}>Instalar ou completar processos iniciais</button></form>
      )}
      {manage && (
        <form action={create} className="mb-4 grid gap-3 sm:grid-cols-[1fr_2fr_auto] sm:items-end">
          <Field label="Nome do novo processo"><input className={inputCls} name="name" required minLength={3} maxLength={100} /></Field>
          <Field label="Objetivo"><input className={inputCls} name="objective" required minLength={3} maxLength={500} /></Field>
          <button className={ghostCls}>Cadastrar</button>
        </form>
      )}
      {back && (
        <div className="mb-4">
          <Card title={`Retorno operacional (${back.days} dias)`}>
            <p className="text-sm">{back.runs} execução(ões), {back.runsPerWeek.toFixed(1)} por semana. Falha: {percent(back.failureRate)}. Com intervenção de pessoa: {percent(back.interventionRate)}.</p>
            <p className="text-sm">Custo de IA registrado: US$ {(back.aiCostMicros / 1_000_000).toFixed(4)}{back.unpricedRuns ? ` (incompleto: ${back.unpricedRuns} execução(ões) sem custo registrado)` : ""}.</p>
            <p className="text-sm">Tempo poupado com referência medida: {minutes(back.saved.measured)}. Com referência estimada: {minutes(back.saved.estimated)}.
              {back.withoutBaseline ? ` ${back.withoutBaseline} processo(s) sem referência manual.` : ""}</p>
            <p className="text-xs text-stone-600">Produtividade operacional, não faturamento. Cada processo considera no máximo as 100 execuções mais recentes.</p>
          </Card>
        </div>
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
