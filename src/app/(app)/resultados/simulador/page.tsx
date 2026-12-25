import Link from "next/link";
import { Badge, buttonCls, Card, Field, ghostCls, inputCls, PageHeader, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { brl } from "@/lib/format";
import { scenario, SCENARIO_LABEL, simulate, type Scenario } from "@/modules/learning/stats";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  await requireContext(["owner", "commercial_manager"]);
  const s = scenario(params), r = simulate(s);
  const n = (v: number) => v.toLocaleString("pt-BR", { maximumFractionDigits: 1 });
  const reais = (v: number) => brl(Math.round(v * 100));
  const rows: [string, (v: number) => string, number][] = [
    ["Qualificadas", n, r.qualified], ["Propostas", n, r.proposals], ["Vendas", n, r.sales], ["Receita", reais, r.revenue],
    ["Margem de contribuição", reais, r.contribution], ["Custo de aquisição", reais, r.acquisition],
    ["Lucro líquido (após aquisição e despesas)", reais, r.profit],
  ];
  return (
    <>
      <PageHeader title="Simulador comercial" hint="Exemplo de cenário com premissas editáveis. Não é meta nem resultado da operação.">
        <Link className={ghostCls} href="/resultados">Voltar</Link>
      </PageHeader>
      <form className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {(Object.keys(SCENARIO_LABEL) as (keyof Scenario)[]).map((k) => (
          <Field key={k} label={SCENARIO_LABEL[k]}><input type="number" name={k} min={0} step="any" defaultValue={s[k]} className={inputCls} /></Field>
        ))}
        <div className="self-end"><button className={buttonCls}>Simular</button></div>
      </form>
      <Card title="Por semana">
        <p className="mb-2"><Badge tone="warn">simulação</Badge></p>
        <Table head={["Item", "Cenário"]}>{rows.map(([k, f, v]) => <tr key={k}><td>{k}</td><td>{f(v)}</td></tr>)}</Table>
        <p className="mt-2 text-xs text-stone-600">
          Contribuição não é lucro. O lucro líquido só desconta o que foi informado aqui; impostos e outras despesas devem entrar em &quot;Despesas fixas&quot;.
          Com despesas e aquisição em zero, o valor de lucro está incompleto.
        </p>
      </Card>
    </>
  );
}
