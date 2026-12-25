/** Relatório semanal e mensal do diretor: fatos do período e, à parte, um cenário rotulado. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAll } from "@/modules/reports/fetch";
import { localDay } from "@/modules/reports/metrics";
import { addDays } from "@/modules/reactivation/queue";
import { loadFacts } from "./data";
import { MIN_SAMPLE, wilson } from "./stats";

export type ReportKind = "weekly" | "monthly";
/** Último período completo: semana de segunda a domingo ou mês civil. */
export function lastPeriod(kind: ReportKind, today: string) {
  if (kind === "weekly") {
    const weekday = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
    const from = addDays(today, -weekday - 7);
    return { from, to: addDays(from, 6) };
  }
  const to = addDays(`${today.slice(0, 7)}-01`, -1);
  return { from: `${to.slice(0, 7)}-01`, to };
}

export type ReportLine = { label: string; value: number | null; unit: "count" | "cents" };
export type ReportContent = { from: string; to: string; facts: ReportLine[]; lossReasons: [string, number][];
  highlights: string[]; scenario: string };

type Row = Record<string, unknown>;

export async function buildReport(db: SupabaseClient, ws: string, o: { from: string; to: string; timezone: string }): Promise<ReportContent> {
  const all = (table: string, cols: string) =>
    fetchAll<Row>((a, b) => db.from(table).select(cols).eq("workspace_id", ws).order("id").range(a, b));
  const within = (v: unknown) => { if (!v) return false; const d = localDay(String(v), o.timezone); return d >= o.from && d <= o.to; };
  const sum = (rows: Row[], k: string) => rows.reduce((t, r) => t + Number(r[k] ?? 0), 0);

  const opps = await all("opportunities", "id,created_at,qualified_at,won_at,loss_reason");
  const won = opps.filter((x) => within(x.won_at));
  const lostIds = new Set((await all("activities", "id,opportunity_id,kind,occurred_at"))
    .filter((a) => a.kind === "stage" && within(a.occurred_at)).map((a) => a.opportunity_id));
  const lost = opps.filter((x) => x.loss_reason && !x.won_at && lostIds.has(x.id));
  const quotes = await all("quotes", "id,opportunity_id");
  const versions = await all("quote_versions", "id,quote_id,version,status,total_cents,published_at");
  const wonIds = new Set(won.map((x) => x.id));
  const sold = new Map<unknown, Row>();
  const wonQuotes = new Set(quotes.filter((q) => wonIds.has(q.opportunity_id)).map((q) => q.id));
  for (const v of versions) {
    if (v.status === "approved" && wonQuotes.has(v.quote_id) && Number(v.version) > Number(sold.get(v.quote_id)?.version ?? 0)) sold.set(v.quote_id, v);
  }
  const withValue = new Set(quotes.filter((q) => sold.has(q.id)).map((q) => q.opportunity_id));
  const spend = (await all("ad_metrics", "id,day,cost_cents,currency,source"))
    .filter((m) => String(m.day).slice(0, 10) >= o.from && String(m.day).slice(0, 10) <= o.to && m.currency === "BRL" && m.source !== "demo");
  const tasks = (await all("agent_tasks", "id,status,finished_at")).filter((t) => within(t.finished_at));
  const retention = (await all("retention_actions", "id,status,revenue_cents,created_at")).filter((r) => within(r.created_at));
  const approvals = (await all("approvals", "id,status")).filter((a) => a.status === "pending");

  const reasons = new Map<string, number>();
  for (const x of lost) reasons.set(String(x.loss_reason), (reasons.get(String(x.loss_reason)) ?? 0) + 1);
  const line = (label: string, value: number | null, unit: ReportLine["unit"] = "count"): ReportLine => ({ label, value, unit });
  const soldCents = sold.size ? sum([...sold.values()], "total_cents") : null;
  const facts = [
    line("Oportunidades novas", opps.filter((x) => within(x.created_at)).length),
    line("Qualificadas no período", opps.filter((x) => within(x.qualified_at)).length),
    line("Propostas publicadas", versions.filter((v) => within(v.published_at)).length),
    line("Ganhas", won.length),
    line("Ganhas sem proposta aprovada", won.filter((x) => !withValue.has(x.id)).length),
    line("Perdidas", lost.length),
    line("Valor aprovado das ganhas (sem descontos lançados)", soldCents, "cents"),
    line("Investimento em mídia registrado", spend.length ? sum(spend, "cost_cents") : null, "cents"),
    line("Tarefas de agentes concluídas", tasks.filter((t) => t.status === "done").length),
    line("Tarefas de agentes com falha", tasks.filter((t) => t.status === "failed").length),
    line("Aprovações pendentes agora", approvals.length),
    line("Ações de retenção criadas", retention.length),
    line("Horas de operação", null),
  ];

  // Cenário: propostas em aberto × taxa histórica de ganho de quem recebeu proposta.
  const history = (await loadFacts(db, ws, { from: addDays(o.to, -365), to: o.to, timezone: o.timezone }))
    .filter((f) => f.proposal && (f.won || f.lost));
  const open = versions.filter((v) => v.status === "published" && v.published_at && localDay(String(v.published_at), o.timezone) <= o.to);
  const interval = history.length >= MIN_SAMPLE ? wilson(history.filter((f) => f.won).length, history.length) : null;
  const openCents = sum(open, "total_cents");
  const reais = (c: number) => (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const scenario = interval && open.length
    ? `Cenário, não é fato: ${reais(openCents * interval[0])} a ${reais(openCents * interval[1])} das propostas hoje publicadas, pela taxa histórica de ${history.length} decididas.`
    : `Sem base para previsão: ${history.length} propostas decididas (mínimo ${MIN_SAMPLE}).`;

  const highlights: string[] = [];
  if (won.length + lost.length === 0) highlights.push("Nenhuma venda ou perda registrada no período.");
  else if (won.length + lost.length < MIN_SAMPLE) highlights.push("Amostra insuficiente para concluir sobre taxas do período.");
  const top = [...reasons].sort((a, b) => b[1] - a[1])[0];
  if (top) highlights.push(`Motivo de perda mais frequente: ${top[0]} (${top[1]} de ${lost.length}).`);
  if (approvals.length) highlights.push(`${approvals.length} aprovações aguardam decisão.`);
  return { from: o.from, to: o.to, facts, lossReasons: [...reasons], highlights, scenario };
}

/** Grava (ou regrava) o relatório do último período completo. `admin` obrigatório: a tabela é do servidor. */
export async function saveReport(admin: SupabaseClient, ws: string, kind: ReportKind, today: string, timezone: string) {
  const p = lastPeriod(kind, today);
  const content = await buildReport(admin, ws, { ...p, timezone });
  const { error } = await admin.from("director_reports").upsert(
    { workspace_id: ws, kind, period_start: p.from, content }, { onConflict: "workspace_id,kind,period_start" });
  if (error) throw new Error(error.message);
  return content;
}
