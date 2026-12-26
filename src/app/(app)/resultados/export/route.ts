import { requireContext } from "@/lib/auth";
import { loadFacts } from "@/modules/learning/data";
import { DIMENSIONS, group } from "@/modules/learning/stats";
import { toCsv } from "@/modules/reports/csv";
import { label, query } from "../view";

export async function GET(request: Request) {
  const { supabase, workspace, user } = await requireContext(["owner", "commercial_manager"]);
  const q = query(Object.fromEntries(new URL(request.url).searchParams), workspace.timezone);
  const r = group(await loadFacts(supabase, workspace.id, { from: q.from, to: q.to, timezone: workspace.timezone }), (f) => f[q.dimension]);
  const csv = toCsv([
    [DIMENSIONS[q.dimension], "amostra", "qualificadas", "com proposta", "ganhas", "perdidas", "taxa de ganho", "intervalo mín.",
      "intervalo máx.", "valor aprovado (R$)", "ganhas com valor", "observação"],
    ...[...r.rows, ...(r.absent ? [r.absent] : [])].map((m) => [m === r.absent ? m.key : label(q.dimension, m.key, user.id), m.n, m.qualified, m.proposal, m.won, m.lost, m.winRate, ...m.interval,
      m.valueCents === null ? "" : m.valueCents / 100, m.valued, m.insufficient ? "amostra insuficiente" : ""]),
    ["denominador: total de oportunidades", r.total],
  ]);
  return new Response(csv, { headers: {
    "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "no-store",
    "Content-Disposition": `attachment; filename="metricas-${q.dimension}-${q.from}-${q.to}.csv"`,
  } });
}
