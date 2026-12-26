import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, ghostCls, inputCls, Table } from "@/components/ui";
import { date } from "@/lib/format";
import { agentDef } from "@/modules/agents/registry";
import { TASK_STATUS, TASK_TONE, usd, type TaskStatus } from "../agentes/labels";
import { cancelCycle, saveDailyLimit, startCycle } from "./actions";

export type CycleTask = {
  id: string; agent: string; title: string; status: TaskStatus; summary: string | null; error: string | null;
  depends_on: string[] | null; created_at: string; started_at: string | null; finished_at: string | null;
  output: { skipped?: string[]; attention?: string } | null;
};
export type CycleRun = { task_id: string; tokens: number; cost_micros: number | null };

const OPEN: TaskStatus[] = ["queued", "running", "waiting_human", "waiting_approval"];

function nextAction(t: CycleTask, byId: Map<string, CycleTask>, paused: boolean) {
  if (t.status === "failed") return "Conferir o erro e reprocessar";
  if (t.status === "waiting_human") return "Sua revisão";
  if (t.status === "waiting_approval") return "Sua aprovação";
  if (t.status === "running") return "Aguardar a execução";
  if (t.status !== "queued") return t.output?.attention ? `Conferir: ${t.output.attention}` : "Nada";
  if (paused) return "Liberar as automações";
  const waiting = (t.depends_on ?? []).map((id) => byId.get(id)).filter((d) => d && d.status !== "done");
  if (waiting.length) return `Aguarda: ${[...new Set(waiting.map((d) => d!.title))].join(", ")}`;
  return t.error ? "Nova tentativa agendada" : "Aguarda o processador da fila";
}

const seconds = (t: CycleTask) => (t.started_at && t.finished_at
  ? `${Math.max(0, Math.round((Date.parse(t.finished_at) - Date.parse(t.started_at)) / 1000))} s` : "—");

export function CycleCard({ root, nodes, runs, paused, manager, owner, dailyLimit, timeZone }: {
  root: CycleTask | null; nodes: CycleTask[]; runs: CycleRun[]; paused: boolean; manager: boolean; owner: boolean;
  dailyLimit: number | null; timeZone: string;
}) {
  const all = root ? [root, ...nodes] : [];
  const byId = new Map(all.map((t) => [t.id, t]));
  const open = all.some((t) => OPEN.includes(t.status));
  const skipped = all.flatMap((t) => t.output?.skipped ?? []);
  const spent = (id: string) => {
    const mine = runs.filter((r) => r.task_id === id);
    const tokens = mine.reduce((n, r) => n + r.tokens, 0);
    return tokens ? `${tokens.toLocaleString("pt-BR")} tokens · ${usd(mine.reduce((n, r) => n + Number(r.cost_micros ?? 0), 0))}` : "sem IA";
  };
  return (
    <Card title="Ciclo comercial">
      <p className="mb-2 text-sm text-stone-600">
        Plano do dia e da semana, descoberta, aceite dos sinais aptos, enriquecimento, qualidade, score, abordagem e cadência; em paralelo,
        leads novos, mídia, material, parcerias, compras públicas e retenção; ao fim, análise e consolidação. Só entram agentes
        habilitados. O ciclo não responde clientes nem altera campanhas; as cadências seguem as autorizações já configuradas.
      </p>
      {manager && (
        <div className="mb-3 flex flex-wrap gap-2">
          {!open && <form action={startCycle}><button className={buttonCls}>Rodar ciclo agora</button></form>}
          {open && root && (
            <form action={cancelCycle}><input type="hidden" name="id" value={root.id} /><button className={ghostCls}>Cancelar ciclo</button></form>
          )}
        </div>
      )}
      {!root ? <Empty>Nenhum ciclo executado ainda.</Empty> : (
        <>
          <p className="mb-2 text-sm">Último ciclo: {date(root.created_at, timeZone)}.</p>
          {!!skipped.length && <p className="mb-2 text-sm text-amber-900">Fora deste ciclo: {skipped.join("; ")}.</p>}
          <Table head={["Etapa", "Situação", "Depende de", "Resultado ou falha", "Tempo e custo", "Próxima ação"]}>
            {all.map((t) => (
              <tr key={t.id}>
                <td><Link className="underline" href={`/agentes/${t.id}`}>{t.title}</Link><p className="text-stone-600">{agentDef(t.agent)?.label ?? t.agent}</p></td>
                <td><Badge tone={TASK_TONE[t.status]}>{TASK_STATUS[t.status]}</Badge></td>
                <td>{[...new Set((t.depends_on ?? []).map((id) => byId.get(id)?.title).filter(Boolean))].join(", ") || "—"}</td>
                <td className="break-words">{t.error ?? t.summary ?? "—"}</td>
                <td>{seconds(t)}<p className="text-stone-600">{spent(t.id)}</p></td>
                <td>{nextAction(t, byId, paused)}</td>
              </tr>
            ))}
          </Table>
        </>
      )}
      {owner && (
        <form action={saveDailyLimit} className="mt-4 flex flex-wrap items-end gap-2 border-t border-stone-100 pt-3">
          <div className="min-w-56">
            <Field label="Teto de tokens de IA por dia (vazio = sem teto diário)">
              <input className={inputCls} type="number" name="tokens" min={0} max={100000000} defaultValue={dailyLimit ?? ""} />
            </Field>
          </div>
          <button className={ghostCls}>Salvar teto</button>
        </form>
      )}
    </Card>
  );
}
