import Link from "next/link";
import { Badge, buttonCls, Card, Field, Flash, ghostCls, inputCls, PageHeader, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { brl, date, today } from "@/lib/format";
import { loadFacts } from "@/modules/learning/data";
import { historyRates, scenario, SCENARIO_LABEL, sensitivity, type Scenario } from "@/modules/learning/stats";
import { goalStatus } from "@/modules/reports/goal";
import { cleanInputs, GOAL_FIELDS, goalPlan, listScenarios, SCENARIO_KINDS, type Inputs } from "@/modules/reports/scenarios";
import { remove, save } from "./actions";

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

  // Meta restante: campos vazios vêm da meta do mês; o que não tem base fica em branco.
  const goal = await goalStatus(supabase, workspace.id);
  const reaisText = (c: number) => (c / 100).toFixed(2).replace(".", ",");
  const percentText = (bps: number) => String(bps / 100).replace(".", ",");
  const fromGoal: Inputs = {
    falta: reaisText(goal.gapCents), dias: String(goal.businessDays.remaining),
    ...(goal.rates.ticket.value ? { ticket: reaisText(goal.rates.ticket.value) } : {}),
    ...(goal.rates.leadToProposal.value ? { lead: percentText(goal.rates.leadToProposal.value) } : {}),
    ...(goal.rates.proposalToOrder.value ? { pedido: percentText(goal.rates.proposalToOrder.value) } : {}),
  };
  // Cenário salvo reabre como foi gravado, sem completar com a meta de hoje.
  const reopened = params.salvo === "1";
  const meta: Inputs = { ...(reopened ? {} : fromGoal), ...cleanInputs("goal", params) };
  const historyField = { ticket: goal.rates.ticket, lead: goal.rates.leadToProposal, pedido: goal.rates.proposalToOrder };
  const usesHistory = !reopened && Object.entries(historyField).some(([k, rate]) => rate.source === "history" && meta[k] === fromGoal[k]);
  const plan = goalPlan(meta);
  const saved = await listScenarios(supabase, workspace.id);
  const weekly = cleanInputs("weekly", { ...current, ...Object.fromEntries(Object.entries(changed).map(([k, v]) => [`novo_${k}`, v])) });
  const keep = (values: Inputs, kind: string, fromHistory: boolean) => saved && (
    <form action={save} className="mt-3 flex flex-wrap items-end gap-2">
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="fromHistory" value={fromHistory ? "1" : "0"} />
      {Object.entries(values).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <Field label="Nome do cenário"><input name="name" required minLength={2} maxLength={80} className={inputCls} /></Field>
      <button className={ghostCls}>Salvar cenário</button>
    </form>
  );
  const text = (v: unknown) => (typeof v === "string" ? v : undefined);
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
      <Flash params={{ ok: text(params.ok), erro: text(params.erro) }} />
      <p className="mb-3 text-sm">
        {history ? <><Badge tone="warn">histórico de 12 meses</Badge> {Object.entries(history).map(([k, h]) => h && `${SCENARIO_LABEL[k as keyof Scenario]}: ${n(h.value)}% (n=${h.n})`).filter(Boolean).join("; ")}
          {missing.length > 0 && ` Amostra insuficiente em: ${missing.map((k) => SCENARIO_LABEL[k]).join(", ")} (segue a premissa digitada).`} Os demais campos são premissas.</>
          : params.salvo === "1" ? <><Badge tone="warn">cenário salvo</Badge> Premissas como foram gravadas; a origem está na lista de cenários.</>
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
        {keep(weekly, "weekly", useHistory)}
      </Card>
      <div className="mt-4">
        <Card title="Meta restante">
          <form className="flex flex-wrap items-end gap-2">
            {(Object.keys(GOAL_FIELDS) as (keyof typeof GOAL_FIELDS)[]).map((k) => (
              <Field key={k} label={GOAL_FIELDS[k]}><input name={k} inputMode="decimal" defaultValue={meta[k]} className={inputCls} /></Field>
            ))}
            <button className={buttonCls}>Calcular</button>
          </form>
          <p className="mt-2 text-sm">
            {"error" in plan ? plan.error : `${plan.orders} pedidos, ${plan.proposals} propostas e ${plan.leads} leads`
              + (plan.leadsPerDay === null ? "." : `: ${plan.leadsPerDay} leads e ${plan.proposalsPerDay} propostas por dia útil.`)}
          </p>
          <p className="text-xs text-stone-600">Arredondado para cima em cada etapa. Campo sem amostra no histórico fica vazio: digite uma hipótese.</p>
          {keep(meta, "goal", usesHistory)}
        </Card>
      </div>
      {saved === null ? <p className="mt-4 text-sm"><Badge tone="warn">dados</Badge> Para salvar cenários, aplique a migração 0045.</p> : (
        <div className="mt-4">
          <Card title="Cenários salvos">
            {!saved.length ? <p className="text-sm text-stone-600">Nenhum cenário salvo.</p> : (
              <ul className="space-y-2 text-sm">{saved.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center gap-2">
                  <Link className="underline" href={`/resultados/simulador?${new URLSearchParams({ ...s.inputs, salvo: "1" })}`}>{s.name}</Link>
                  <span className="text-stone-600">{SCENARIO_KINDS[s.kind]}{s.from_history && " · parte das premissas veio do histórico"} · salvo em {date(s.created_at)}</span>
                  <form action={remove}><input type="hidden" name="id" value={s.id} /><button className={ghostCls} aria-label={`Excluir ${s.name}`}>Excluir</button></form>
                </li>
              ))}</ul>
            )}
          </Card>
        </div>
      )}
    </>
  );
}
