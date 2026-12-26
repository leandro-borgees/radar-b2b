import Link from "next/link";
import { Card, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { brl, date, today } from "@/lib/format";
import { overdueReceivables, summarize } from "@/modules/production/finance";
import { loadExclusions } from "@/modules/reports/sales";

export default async function Finance() {
  const { supabase, workspace, role } = await requireContext(["owner", "commercial_manager", "finance"]);
  // ponytail: soma em memória, até o teto de linhas da API (1000 por padrão); virar RPC de agregação antes disso.
  const [versions, orders, entries] = await Promise.all([
    supabase.from("quote_versions").select("id,quote_id,status,total_cents").eq("workspace_id", workspace.id).in("status", ["published", "approved"]),
    supabase.from("production_orders").select("quote_version_id,status").eq("workspace_id", workspace.id),
    supabase.from("finance_entries").select("*").eq("workspace_id", workspace.id),
  ]);
  const error = versions.error ?? orders.error ?? entries.error;
  if (error) throw new Error(error.message);
  const s = summarize(versions.data ?? [], orders.data ?? [], entries.data ?? []);
  // Pedido de teste ou duplicado não gera cobrança.
  const { ids: excluded } = await loadExclusions(supabase, workspace.id);
  const quotes = await supabase.from("quotes").select("id,number,opportunity_id").eq("workspace_id", workspace.id);
  if (quotes.error) throw new Error(quotes.error.message);
  const byId = new Map((quotes.data ?? []).map((q) => [q.id, q]));
  const overdue = overdueReceivables(entries.data ?? [], today(workspace.timezone))
    .filter((o) => !excluded.has(byId.get(o.quoteId)?.opportunity_id ?? ""));
  const undated = (entries.data ?? []).filter((e) => e.kind === "invoiced" && !e.due_on).length;
  const cards: [string, number][] = [
    ["Previsão (aguardando cliente)", s.forecast], ["Aprovado", s.approved], ["Produzido", s.produced], ["Faturado", s.invoiced],
    ["Recebido", s.received], ["Em aberto", s.open], ["Cancelamentos", s.cancelled], ["Descontos", s.discount], ["Custos realizados", s.realizedCost],
  ];
  return (
    <>
      <PageHeader title="Financeiro" hint={`Controle gerencial (${role === "commercial_manager" ? "somente leitura" : "lançamentos dentro de cada orçamento"}). Não emite nota fiscal nem movimenta dinheiro.`} />
      <div className="grid gap-3 sm:grid-cols-3">{cards.map(([label, value]) => <Card key={label} title={label}><p className="text-2xl font-semibold">{brl(value)}</p></Card>)}</div>
      <div className="mt-4">
        <Card title="Recebimento atrasado">
          {!overdue.length ? <p className="text-sm">Nenhum atraso entre os lançamentos com vencimento.</p> : (
            <ul className="text-sm">{overdue.map((o) => (
              <li key={o.quoteId}><Link className="underline" href={`/cotacoes/${o.quoteId}`}>Orçamento {byId.get(o.quoteId)?.number}</Link>: {brl(o.cents)} vencido desde {date(o.since)}</li>
            ))}</ul>
          )}
          {undated > 0 && <p className="mt-2 text-xs text-stone-600">{undated} faturamento(s) sem vencimento informado ficam fora do alerta.</p>}
        </Card>
      </div>
    </>
  );
}
