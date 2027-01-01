import Link from "next/link";
import { Card, Empty, Flash, ghostCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { pickProvider } from "@/modules/ai/provider";
import { missingTable, NO_HISTORY, suggestQueries } from "@/modules/intel/research";
import { sourceMetrics, suggestSources, type MetricSignal } from "@/modules/intel/research-metrics";
import { fetchAll } from "@/modules/reports/fetch";
import { NO_CLAUDE } from "@/modules/signals/ai-search";
import { suggestSource } from "./actions";

type Run = {
  id: string; request: string; status: "done" | "error"; error: string | null; queries: string[];
  results: { url: string; title: string; publishedOn: string | null; quotes: string[]; companies?: string[] }[];
  searches: number; tokens: number; cost_micros: number | null; found: number; duplicates: number; added: number; created_at: string;
};
const COLS = ["Fonte", "Sinais", "Empresas", "Aceitos", "Descartados", "Contatos", "Oportunidades", "Vendas"];

export default async function Page({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const params = await searchParams;
  const { supabase, workspace, role } = await requireContext(COMMERCIAL);
  const ws = workspace.id;
  const [runs, settings, sources, signals, contacts, won] = await Promise.all([
    supabase.from("research_runs")
      .select("id,request,status,error,queries,results,searches,tokens,cost_micros,found,duplicates,added,created_at")
      .eq("workspace_id", ws).order("created_at", { ascending: false }).limit(30),
    supabase.from("radar_settings").select("segments,regions,priority_zones").eq("workspace_id", ws).maybeSingle(),
    supabase.from("signal_sources").select("url").eq("workspace_id", ws),
    fetchAll<MetricSignal>((a, b) => supabase.from("signals").select("source_name,company_name,company_id,status,opportunity_id")
      .eq("workspace_id", ws).order("id").range(a, b)),
    fetchAll<{ company_id: string | null }>((a, b) => supabase.from("contacts").select("company_id")
      .eq("workspace_id", ws).not("status", "in", "(invalid,outdated,ineligible)").order("id").range(a, b)),
    fetchAll<{ id: string }>((a, b) => supabase.from("opportunities").select("id")
      .eq("workspace_id", ws).not("won_at", "is", null).order("id").range(a, b)),
  ]);
  if (runs.error && !missingTable(runs.error)) throw new Error(runs.error.message);
  const history = (runs.data ?? []) as Run[];
  const perCompany = new Map<string, number>();
  for (const c of contacts) if (c.company_id) perCompany.set(c.company_id, (perCompany.get(c.company_id) ?? 0) + 1);
  const metrics = sourceMetrics(signals, perCompany, new Set(won.map((o) => o.id))).slice(0, 30);
  const suggestions = suggestSources(history, (sources.data ?? []).map((s) => s.url));
  const queries = suggestQueries(settings.data ?? {});
  const canAdd = role === "owner" || role === "commercial_manager";

  return (
    <>
      <PageHeader title="Pesquisas e desempenho" hint="O que foi pesquisado, o que cada fonte rendeu e onde procurar mais">
        <Link className={ghostCls} href="/sinais">Voltar aos sinais</Link>
      </PageHeader>
      <Flash params={params} />
      {pickProvider(process.env)?.provider !== "anthropic" && <p role="alert" className="mb-4 rounded-md bg-amber-50 p-3 text-sm text-amber-900">{NO_CLAUDE}</p>}
      <div className="space-y-4">
        <Card title="Pedidos sugeridos pelo perfil ideal">
          {queries.length ? (
            <>
              <ul className="list-disc pl-5 text-sm">{queries.map((q) => <li key={q}>{q}</li>)}</ul>
              <p className="mt-2 text-sm text-stone-600">Use na busca inteligente ou peça ao Radar IA.</p>
            </>
          ) : <p className="text-sm text-stone-600">Cadastre segmentos e regiões em Configurações do Radar.</p>}
        </Card>
        <Card title="Desempenho por fonte">
          {!metrics.length ? <Empty>Nenhum sinal registrado.</Empty> : (
            <div tabIndex={0} role="region" aria-label="Resultados da pesquisa" className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead><tr>{COLS.map((c) => <th key={c} scope="col" className="p-2 font-medium">{c}</th>)}</tr></thead>
                <tbody>
                  {metrics.map((m) => (
                    <tr key={m.source} className="border-t border-stone-200">
                      <th scope="row" className="p-2 font-normal">{m.source}</th>
                      {[m.signals, m.companies, m.accepted, m.dismissed, m.contacts, m.opportunities, m.sales].map((v, i) => <td key={i} className="p-2">{v}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        {suggestions.length > 0 && (
          <Card title="Novas fontes sugeridas">
            <ul className="space-y-2 text-sm">
              {suggestions.map((s) => (
                <li key={s.domain} className="flex flex-wrap items-center gap-3">
                  <a className="underline" href={s.url} target="_blank" rel="noreferrer">{s.domain}</a>
                  <span className="text-stone-600">{s.kind} · {s.uses} achado(s)</span>
                  {canAdd && (
                    <form action={suggestSource}>
                      <input type="hidden" name="url" value={s.url} />
                      <button className={ghostCls}>Incluir para revisão</button>
                    </form>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        )}
        <Card title="Histórico">
          {runs.error ? <p className="text-sm text-stone-600">{NO_HISTORY}</p> : !history.length ? <Empty>Nenhuma pesquisa registrada.</Empty> : (
            <ul className="space-y-3 text-sm">
              {history.map((r, i) => (
                <li key={r.id} className="rounded-md border border-stone-200 p-3">
                  <p className="font-medium">{r.request}</p>
                  <p className="text-stone-600">
                    {date(r.created_at, workspace.timezone)} · {r.status === "error" ? `falhou: ${r.error}` : `${r.found} achado(s), ${r.added} salvo(s), ${r.duplicates} repetido(s)`}
                    {" · "}{r.searches} busca(s), {r.tokens} tokens{r.cost_micros === null ? "" : ` · custo estimado US$ ${(r.cost_micros / 1e6).toFixed(3)}`}
                  </p>
                  {r.added > 0 && (
                    <Link className="text-sm underline" href={`/sinais?status=needs_review&desde=${encodeURIComponent(r.created_at)}${history[i - 1] ? `&ate=${encodeURIComponent(history[i - 1].created_at)}` : ""}`}>
                      Ver sinais desta execução (mantém o status de revisão)
                    </Link>
                  )}
                  <details className="mt-1">
                    <summary className="cursor-pointer text-stone-600">Consultas e resultados ({r.results.length})</summary>
                    {r.queries.length > 0 && <p className="my-1">Consultas: {r.queries.join("; ")}</p>}
                    <ul className="list-disc pl-5">
                      {r.results.map((h) => (
                        <li key={h.url}>
                          <a className="underline" href={h.url} target="_blank" rel="noreferrer">{h.title || h.url}</a>
                          {h.publishedOn && ` (${date(h.publishedOn)})`}
                          {h.companies?.length ? ` · ${h.companies.join(", ")}` : ""}
                          {h.quotes[0] && <span className="block text-stone-600">&quot;{h.quotes[0]}&quot;</span>}
                        </li>
                      ))}
                    </ul>
                  </details>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
