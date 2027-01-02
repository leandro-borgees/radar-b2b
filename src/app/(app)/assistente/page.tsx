import Link from "next/link";
import { Card, Empty, Field, Flash, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { describe, type Source, type Stored } from "@/modules/assistant/service";
import { ask, confirm } from "./actions";
import { Submit } from "./submit";

// Uma pesquisa na web confirmada aqui pode levar alguns minutos.
export const maxDuration = 300;

type Message = { id: string; role: "user" | "assistant"; body: string; sources: Stored[]; task_id: string | null; created_at: string };

export default async function Page({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const params = await searchParams;
  const { supabase, workspace, user } = await requireContext(COMMERCIAL);
  const { data, error } = await supabase.from("assistant_messages").select("id,role,body,sources,task_id,created_at")
    .eq("workspace_id", workspace.id).eq("user_id", user.id).order("created_at", { ascending: false }).limit(30);
  if (error) throw new Error(error.message);
  const messages = (data as Message[]).reverse();
  const link = (s: Source, i: number) => (
    <li key={i}><Link className="underline" href={s.href}>{s.label}</Link></li>
  );

  return (
    <>
      <PageHeader title="Radar IA" hint="Pergunte sobre os dados desta operação. Ações só acontecem depois da sua confirmação." />
      <Flash params={params} />
      {!messages.length ? (
        <Empty>Exemplos: &quot;o que está atrasado?&quot;, &quot;o que sabemos da empresa Acme?&quot;, &quot;crie uma tarefa para ligar amanhã&quot;, &quot;rode o plano do dia&quot;.</Empty>
      ) : (
        <ol className="space-y-3" aria-label="Conversa">
          {messages.map((m) => {
            const sources = m.sources.filter((s): s is Source => !("proposal" in s));
            const cited = sources.filter((s) => s.cited);
            const proposal = m.sources.find((s) => "proposal" in s);
            return (
              <li key={m.id} className={"rounded-card border p-3 text-sm shadow-card " + (m.role === "user" ? "ml-6 border-line bg-bg2" : "mr-6 border-line bg-surface")}>
                <p className="mb-1 text-xs text-muted">{m.role === "user" ? "Você" : "Radar IA"} · {date(m.created_at, workspace.timezone)}</p>
                <p className="whitespace-pre-wrap text-ink">{m.body}</p>
                {cited.length > 0 && (<><p className="mt-2 font-medium text-ink">Fontes citadas</p><ul className="list-disc pl-5">{cited.map(link)}</ul></>)}
                {sources.length > 0 && (
                  <details className="mt-2" open={!cited.length}>
                    <summary className="cursor-pointer text-muted">Dados consultados ({sources.length})</summary>
                    <ul className="list-disc pl-5">{sources.map(link)}</ul>
                  </details>
                )}
                {proposal && "proposal" in proposal && (m.task_id ? (
                  <p className="mt-2 text-muted">
                    Ação confirmada.{proposal.proposal.type === "run_agent" && <> <Link className="underline" href={`/agentes/${m.task_id}`}>Acompanhar</Link></>}
                  </p>
                ) : (
                  <form action={confirm} className="mt-2">
                    <input type="hidden" name="id" value={m.id} />
                    <span className="sr-only">{describe(proposal.proposal)}</span>
                    <Submit pending="Executando…">Confirmar</Submit>
                  </form>
                ))}
              </li>
            );
          })}
        </ol>
      )}
      <div className="mt-4">
        <Card>
          <form action={ask} className="space-y-3">
            <Field label="Sua pergunta ou pedido">
              <textarea className={inputCls} name="question" rows={3} required minLength={2} maxLength={1000} />
            </Field>
            <Submit pending="Consultando…">Enviar</Submit>
          </form>
        </Card>
      </div>
    </>
  );
}
