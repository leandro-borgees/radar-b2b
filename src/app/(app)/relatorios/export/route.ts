import { requireContext } from "@/lib/auth";
import type { ReportContent } from "@/modules/learning/report";
import { toCsv } from "@/modules/reports/csv";
import { loadReport, parsePeriod } from "@/modules/reports/data";
import { channelOf, localDay } from "@/modules/reports/metrics";

const reais = (c: number | null | undefined) => (c === null || c === undefined ? "" : c / 100);

async function directorCsv(db: Awaited<ReturnType<typeof requireContext>>["supabase"], ws: string, role: string, id: string) {
  if (role === "finance") return new Response("Sem permissão.", { status: 403 });
  const { data } = await db.from("director_reports").select("kind,period_start,content").eq("workspace_id", ws).eq("id", id).maybeSingle();
  const c = data?.content as Partial<ReportContent> | undefined;
  if (!data || !c?.facts) return new Response("Relatório não encontrado.", { status: 404 });
  const csv = toCsv([
    ["item", "valor"], ["período", `${c.from} a ${c.to}`],
    ...c.facts.map((f) => [f.label, f.value === null ? "não informado" : f.unit === "cents" ? f.value / 100 : f.value]),
    ...(c.lossReasons ?? []).map(([reason, n]) => [`Perda: ${reason}`, n]),
    ...(c.highlights ?? []).map((h) => ["destaque", h]), ["cenário", c.scenario ?? ""],
  ]);
  return new Response(csv, { headers: {
    "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "no-store",
    "Content-Disposition": `attachment; filename="diretor-${data.kind}-${data.period_start}.csv"`,
  } });
}

/** Restrito a quem pode ver finanças. Sem dados de contato. */
export async function GET(request: Request) {
  const { supabase, workspace, role } = await requireContext(["owner", "commercial_manager", "finance"]);
  const q = new URL(request.url).searchParams;
  const tz = workspace.timezone;
  const id = q.get("relatorio");
  if (id) return directorCsv(supabase, workspace.id, role, id);
  const p = parsePeriod({ de: q.get("de") ?? undefined, ate: q.get("ate") ?? undefined }, tz);
  const r = await loadReport(supabase, workspace.id, role, p, tz, ["received", "response"]);
  const csv = toCsv([
    ["tipo", "data", "descrição", "canal", "valor (R$)", "custo (R$)", "observação"],
    ...r.won.map(({ opp, sale }) => ["venda", localDay(opp.won_at!, tz), opp.title, channelOf(opp),
      reais(sale?.netCents), reais(sale?.costCents), sale ? "" : "sem proposta aprovada"]),
    ...r.spend.map((s) => ["mídia", s.day, `${s.campaign_external_id} / ${s.creative_key}`, s.channel,
      reais(Number(s.cost_cents)), "", s.source === "demo" ? "DEMONSTRAÇÃO" : s.currency === "BRL" ? "" : s.currency]),
  ]);
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="resultados-${p.from}-${p.to}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
