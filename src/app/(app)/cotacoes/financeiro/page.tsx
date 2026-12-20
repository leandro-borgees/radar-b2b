import { Card, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { brl } from "@/lib/format";
import { summarize } from "@/modules/production/finance";

export default async function Finance() {
  const { supabase, workspace, role } = await requireContext(["owner", "commercial_manager", "finance"]);
  // ponytail: soma em memória, até o teto de linhas da API (1000 por padrão); virar RPC de agregação antes disso.
  const [versions, orders, entries] = await Promise.all([
    supabase.from("quote_versions").select("id,quote_id,status,total_cents").eq("workspace_id", workspace.id).in("status", ["published", "approved"]),
    supabase.from("production_orders").select("quote_version_id,status").eq("workspace_id", workspace.id),
    supabase.from("finance_entries").select("quote_id,kind,amount_cents").eq("workspace_id", workspace.id),
  ]);
  const error = versions.error ?? orders.error ?? entries.error;
  if (error) throw new Error(error.message);
  const s = summarize(versions.data ?? [], orders.data ?? [], entries.data ?? []);
  const cards: [string, number][] = [
    ["Previsão (aguardando cliente)", s.forecast], ["Aprovado", s.approved], ["Produzido", s.produced], ["Faturado", s.invoiced],
    ["Recebido", s.received], ["Em aberto", s.open], ["Cancelamentos", s.cancelled], ["Descontos", s.discount], ["Custos realizados", s.realizedCost],
  ];
  return (
    <>
      <PageHeader title="Financeiro" hint={`Controle gerencial (${role === "commercial_manager" ? "somente leitura" : "lançamentos dentro de cada orçamento"}). Não emite nota fiscal nem movimenta dinheiro.`} />
      <div className="grid gap-3 sm:grid-cols-3">{cards.map(([label, value]) => <Card key={label} title={label}><p className="text-2xl font-semibold">{brl(value)}</p></Card>)}</div>
    </>
  );
}
