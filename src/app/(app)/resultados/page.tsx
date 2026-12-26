import Link from "next/link";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { loadFacts } from "@/modules/learning/data";
import { DIMENSIONS, group, MIN_SAMPLE } from "@/modules/learning/stats";
import { areaBottlenecks } from "@/modules/reports/bottlenecks";
import { goalStatus } from "@/modules/reports/goal";
import { loadMoney } from "@/modules/reports/money";
import { GoalCard } from "./goal-card";
import { MoneyCard } from "./money-card";
import { label, money, pct, query } from "./view";

export default async function Page({ searchParams }: { searchParams: Promise<{ dim?: string; de?: string; ate?: string; ok?: string; erro?: string }> }) {
  const params = await searchParams;
  const { supabase, workspace, user, role } = await requireContext(["owner", "commercial_manager"]);
  const q = query(params, workspace.timezone);
  const goal = await goalStatus(supabase, workspace.id);
  const areas = await areaBottlenecks(supabase, workspace.id, role, workspace.timezone);
  const month = await loadMoney(supabase, workspace.id, role, workspace.timezone);
  const facts = await loadFacts(supabase, workspace.id, { from: q.from, to: q.to, timezone: workspace.timezone });
  const result = group(facts, (f) => f[q.dimension]);
  const ai = group(facts, (f) => (f.aiAssisted ? "Com IA registrada" : "Sem IA registrada"));

  // O grupo sem dado aparece como última linha.
  const all = (g: typeof result) => (g.absent ? [...g.rows, g.absent] : g.rows);
  const table = (rows: typeof result.rows, head: string, name: (k: string) => string) => (
    <Table head={[head, "Amostra", "Qualificadas", "Com proposta", "Ganhas", "Perdidas", "Ganhas ÷ amostra (intervalo 95%)", "Valor aprovado"]}>
      {rows.map((r) => (
        <tr key={r.key}>
          <td>{name(r.key)} {r.insufficient && <Badge tone="warn">amostra insuficiente</Badge>}</td>
          <td>{r.n}</td><td>{r.qualified}</td><td>{r.proposal}</td><td>{r.won}</td><td>{r.lost}</td>
          <td>{r.won} de {r.n} = {pct(r.winRate)} ({pct(r.interval[0])} a {pct(r.interval[1])})</td>
          <td>{money(r.valueCents)} {r.won > 0 && <span className="text-xs text-stone-600">({r.valued} de {r.won} ganhas com valor)</span>}</td>
        </tr>
      ))}
    </Table>
  );
  const search = `dim=${q.dimension}&de=${q.from}&ate=${q.to}`;

  return (
    <>
      <PageHeader title="Resultados" hint="Oportunidades que entraram no período, com o desfecho conhecido até a data final.">
        <nav aria-label="Aprendizado" className="flex flex-wrap gap-2">
          <Link className={ghostCls} href="/resultados/experimentos">Experimentos</Link>
          <Link className={ghostCls} href="/resultados/estrategia">Estratégia</Link>
          <Link className={ghostCls} href="/resultados/tempo">Tempo</Link>
          <Link className={ghostCls} href="/resultados/simulador">Simulador</Link>
          <a className={ghostCls} href={`/resultados/export?${search}`}>Exportar CSV</a>
        </nav>
      </PageHeader>
      <Flash params={params} />
      <div className="mb-4 space-y-4"><GoalCard goal={goal} areas={areas} /><MoneyCard money={month} timezone={workspace.timezone} /></div>
      <form className="mb-4 flex flex-wrap items-end gap-2">
        <Field label="Agrupar por">
          <select name="dim" defaultValue={q.dimension} className={inputCls}>
            {Object.entries(DIMENSIONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </Field>
        <Field label="Entrada de"><input type="date" name="de" defaultValue={q.from} className={inputCls} /></Field>
        <Field label="Até"><input type="date" name="ate" defaultValue={q.to} className={inputCls} /></Field>
        <button className={buttonCls}>Aplicar</button>
      </form>
      <div className="space-y-4">
        <p className="text-sm">
          {result.total} oportunidades. Sem este dado: {result.missing}
          {result.missingRate !== null && ` (${pct(result.missingRate)})`}. Abaixo de {MIN_SAMPLE} por grupo não há conclusão.
        </p>
        {!result.total ? <Empty>Sem dados para este agrupamento no período.</Empty>
          : table(all(result), DIMENSIONS[q.dimension], (k) => (k === result.absent?.key ? k : label(q.dimension, k, user.id)))}
        <Card title="Com IA e sem IA registrada">
          {!ai.rows.length ? <Empty>Sem oportunidades no período.</Empty> : table(ai.rows, "Grupo", (k) => k)}
          <p className="mt-2 text-xs text-stone-600">
            &quot;Com IA&quot; = há tarefa de agente concluída, respondida por modelo, ligada à oportunidade. O restante pode ter usado IA sem registro.
            Os grupos não foram sorteados: a diferença não prova efeito. Tempo de operação: ver a aba Tempo.
          </p>
        </Card>
        <p className="text-xs text-stone-600">
          Coortes recentes ainda amadurecem. Produto e valor só existem para quem chegou a proposta. Score calculado depois do desfecho conta como ausente.
          A Skill vem da última qualificação gravada ou da sugestão de proposta; os grupos não foram sorteados e a diferença não prova efeito.
          Canal do primeiro contato considera só envio, registro manual ou mensagem no chat do site; simulação não conta.
          Segmento e região usam o cadastro atual da empresa. Não há modelo preditivo.
        </p>
      </div>
    </>
  );
}
