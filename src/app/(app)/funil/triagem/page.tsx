import Link from "next/link";
import { buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { decideTriage } from "../actions";

export default async function Page({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { supabase, workspace } = await requireContext(["owner", "commercial_manager"]);
  const { data, error } = await supabase.from("opportunities").select("id,title,signal_reason,created_at,companies(name)")
    .eq("workspace_id", workspace.id).eq("needs_triage", true).order("created_at").limit(50);
  return (
    <>
      <PageHeader title="Triagem da carteira protegida" hint="Pedidos espontâneos e oportunidades de contas protegidas">
        <Link className={ghostCls} href="/funil">Funil</Link>
      </PageHeader>
      <Flash params={await searchParams} />
      {error ? <Empty>Não foi possível carregar a triagem.</Empty> : !data.length ? <Empty>Nenhum pedido aguardando triagem.</Empty> : (
        <div className="grid gap-3 lg:grid-cols-2">
          {data.map((o) => (
            <Card key={o.id} title={o.title}>
              <p className="text-sm">{(o.companies as unknown as { name: string } | null)?.name} · {date(o.created_at, workspace.timezone)}</p>
              <p className="mb-3 text-sm text-stone-600">{o.signal_reason}</p>
              <form action={decideTriage} className="space-y-2">
                <input type="hidden" name="id" value={o.id} />
                <Field label="Justificativa"><textarea className={inputCls} name="justification" minLength={10} required /></Field>
                <Field label="Validade da exceção, em dias (só ao liberar)"><input className={inputCls} type="number" name="days" min={1} max={365} defaultValue={30} /></Field>
                <div className="flex flex-wrap gap-2">
                  <button className={buttonCls} name="decision" value="release">Liberar atendimento</button>
                  <button className={ghostCls} name="decision" value="close">Encerrar (conta da parceira)</button>
                </div>
              </form>
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
