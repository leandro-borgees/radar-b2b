import Link from "next/link";
import { Badge, buttonCls, Card, Field, ghostCls, inputCls, PageHeader, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { brl, today } from "@/lib/format";
import { loadFacts } from "@/modules/learning/data";
import { historyRates, scenario, SCENARIO_LABEL, sensitivity, type Scenario } from "@/modules/learning/stats";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const { supabase, workspace } = await requireContext(["owner", "commercial_manager"]);
  const useHistory = params.base === "historico";
  const to = today(workspace.timezone);
  const history = useHistory ? historyRates(await loadFacts(supabase, workspace.id,
    { from: `${Number(to.slice(0, 4)) - 1}${to.slice(4)}`, to, timezone: workspace.timezone })) : null;

  const current = scenario(params);
  for (const [k, h] of Object.entries(history ?? {})) if (h) current[k as keyof Scenario] = Math.round(h.value * 10) / 10;
  // Cenário proposto: os campos "novo_*"; o que ficar vazio repete o atual.
  const changed = Object.fromEntries(Object.entries(params).filter(([k, v]) => k.startsWith("novo_") && typeof v === "string" && v.trim())
    .map(([k, v]) => [k.slice(5), v as string]));
  const proposed = scenario({ ...Object.fromEntries(Object.entries(current).map(([k, v]) => [k, String(v)])), ...changed });
  const a = sensitivity(current, history ?? {}), b = sensitivity(proposed, history ?? {});

  const n = (v: number) => v.toLocaleString("pt-BR", { maximumFractionDigits: 1 });
  const reais = (v: number) => brl(Math.round(v * 100));
  const rows: [string, (v: number) => string, keyof typeof a.base][] = [
    ["Qualificadas", n, "qualified"], ["Propostas", n, "proposals"], ["Vendas", n, "sales"], ["Receita", reais, "revenue"],
    ["Margem de contribuição", reais, "contribution"], ["Custo de aquisição", reais, "acquisition"],
    ["Lucro líquido (após aquisição e despesas)", reais, "profit"],
  ];
  const missing = history ? (Object.keys(history) as (keyof typeof history)[]).filter((k) => !history[k]) : [];
  return (
    <>
      <PageHeader title="Simulador comercial" hint="Offline: atual contra proposto. Não é meta, previsão nem promessa, e não gasta nada.">
        <div className="flex flex-wrap gap-2">
          <Link className={ghostCls} href={useHistory ? "/resultados/simulador" : "/resultados/simulador?base=historico"}>
            {useHistory ? "Usar premissas sintéticas" : "Usar taxas do histórico"}
          </Link>
          <Link className={ghostCls} href="/resultados">Voltar</Link>
        </div>
      </PageHeader>
      <p className="mb-3 text-sm">
        {history ? <><Badge tone="warn">histórico de 12 meses</Badge> {Object.entries(history).map(([k, h]) => h && `${SCENARIO_LABEL[k as keyof Scenario]}: ${n(h.value)}% (n=${h.n})`).filter(Boolean).join("; ")}
          {missing.length > 0 && ` Amostra insuficiente em: ${missing.map((k) => SCENARIO_LABEL[k]).join(", ")} (segue a premissa digitada).`} Os demais campos são premissas.</>
          : <><Badge tone="warn">dados sintéticos</Badge> Premissas de exemplo ou digitadas; não são resultados da operação.</>}
      </p>
      <form className="mb-4 space-y-3">
        {useHistory && <input type="hidden" name="base" value="historico" />}
        {([["Cenário atual", "", current], ["Proposto (vazio = igual ao atual)", "novo_", null]] as const).map(([title, prefix, values]) => (
          <fieldset key={title} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <legend className="mb-1 text-sm font-medium">{title}</legend>
            {(Object.keys(SCENARIO_LABEL) as (keyof Scenario)[]).map((k) => (
              <Field key={k} label={SCENARIO_LABEL[k]}>
                <input type="number" name={prefix + k} min={0} step="any" defaultValue={values ? values[k] : changed[k]} className={inputCls} />
              </Field>
            ))}
          </fieldset>
        ))}
        <button className={buttonCls}>Simular</button>
      </form>
      <Card title="Por semana">
        <Table head={["Item", "Atual", "Proposto", "Faixa do proposto"]}>
          {rows.map(([k, f, key]) => <tr key={k}><td>{k}</td><td>{f(a.base[key])}</td><td>{f(b.base[key])}</td><td>{f(b.low[key])} a {f(b.high[key])}</td></tr>)}
        </Table>
        <p className="mt-2 text-xs text-stone-600">
          A faixa move qualificação, proposta e fechamento juntas: pelo intervalo de 95% do histórico quando há amostra, senão em 20% para cada lado.
          Contribuição não é lucro; impostos e outras despesas devem entrar em &quot;Despesas fixas&quot;.
        </p>
      </Card>
    </>
  );
}
