/**
 * Briefing determinístico do diretor (sem IA): meta, riscos, frescor das fontes e plano do dia.
 * `db` é o cliente service_role. Sem a migração 0032 nada é gravado e as leituras devolvem vazio.
 */
import { dueSteps, missingTable as missingSeasonal } from "@/modules/seasonal/due";
import type { SupabaseClient } from "@supabase/supabase-js";
import { today } from "@/lib/format";
import { waitingLeads } from "@/modules/crm/lead-alert";
import { revenueRisk } from "@/modules/alerts/revenue";
import { loadCentral } from "@/app/(app)/hoje/data";
import { goalStatus } from "@/modules/reports/goal";
import { chunks, fetchAll } from "@/modules/reports/fetch";
import { missingTable } from "@/modules/reports/sales";
import { suggestEditorial } from "@/modules/marketing/editorial";
import { parseBriefing } from "./config";
import { scoreOpportunity, total, type Candidate } from "./score";
import type { MonthlyClose, Review } from "./review";
import { patterns } from "@/modules/reputation/service";
import { CATEGORIES, URGENCY, type Category } from "@/modules/reputation/rules";

/** Começo da nota de um item replanejado: a próxima ação e a dependência dele não são refeitas. */
export const REPLANNED = "Replanejado";
export type Freshness = { source: string; asOf: string | null; status: "ok" | "atrasado" | "sem dados" | "erro" | "indisponível"; note?: string };
export type BriefingContent = {
  day: string; generatedAt: string; timezone: string;
  goal: null | {
    month: string; targetCents: number; targetSource: string; closedCents: number; gapCents: number; orders: number;
    expectedToDateCents: number; requiredPerDayCents: number | null; remainingDays: number; atRisk: boolean;
    openProposals: { count: number; cents: number };
    /** Previsão base do mês (goalStatus), quando há premissa de fechamento. */
    forecastCents: number | null;
  };
  /** Meta como estava no primeiro briefing do dia: refazer não reescreve a previsão. */
  baseline?: BriefingContent["goal"];
  counts: Record<string, number | null>;
  risks: { text: string; href: string }[];
  freshness: Freshness[];
  limitations: string[];
  /** Candidatas que não couberam na capacidade do dia. */
  omitted: number;
  review?: Review;
  close?: MonthlyClose;
};
export type Stored = { period_start: string; content: BriefingContent; updated_at: string };

/** Itens rejeitados não voltam ao plano por este tempo. */
const REJECT_DAYS = 7;
const STALE_MEDIA_DAYS = 3;
/** Reuniões realizadas há até estes dias entram no plano quando têm pendência. */
const MEETING_DAYS = 21;
/** Novidade: criada há no máximo estes dias, com prioridade ou pontuação mínima, até este teto por tipo. */
const NEW_DAYS = 7, RELEVANT = 60, PER_KIND = 3;
/** Decisões que acompanham o item de um dia para o outro, enquanto ele continuar pendente. */
const CARRIED = ["approved", "taken_over", "paused", "returned"];
const must = <T>(r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};

export type BriefingKind = "daily" | "weekly" | "monthly";

export async function loadBriefing(db: SupabaseClient, ws: string, kind: BriefingKind = "daily", period?: string) {
  let query = db.from("director_briefings").select("period_start,content,updated_at").eq("workspace_id", ws).eq("kind", kind);
  if (period) query = query.eq("period_start", period);
  const { data, error } = await query.order("period_start", { ascending: false }).limit(1);
  if (error) {
    if (missingTable(error)) return null;
    throw new Error(error.message);
  }
  return (data?.[0] ?? null) as Stored | null;
}

export async function saveBriefing(db: SupabaseClient, ws: string, kind: BriefingKind, period: string, content: BriefingContent) {
  const { error } = await db.from("director_briefings").upsert(
    { workspace_id: ws, kind, period_start: period, content, updated_at: content.generatedAt },
    { onConflict: "workspace_id,kind,period_start" });
  // 23514: banco sem a migração 0044 ainda não aceita o fechamento mensal.
  if (error && !missingTable(error) && !(kind === "monthly" && error.code === "23514")) throw new Error(error.message);
  return !error;
}

/**
 * Valor das propostas publicadas e ainda válidas, por oportunidade, e a margem delas. A margem só existe quando
 * todas têm custo registrado e sem pendência; senão é "não informada".
 */
async function openValue(db: SupabaseClient, ws: string, day: string, ids: string[]) {
  const quotes: { id: string; opportunity_id: string }[] = [];
  for (const part of chunks(ids))
    quotes.push(...await fetchAll<{ id: string; opportunity_id: string }>((a, b) => db.from("quotes").select("id,opportunity_id")
      .eq("workspace_id", ws).in("opportunity_id", part).order("id").range(a, b)));
  const latest = new Map<string, { id: string; version: number; cents: number }>();
  for (const part of chunks(quotes.map((q) => q.id))) {
    for (const v of await fetchAll<{ id: string; quote_id: string; version: number; total_cents: number }>((a, b) => db.from("quote_versions")
      .select("id,quote_id,version,total_cents").eq("workspace_id", ws).eq("status", "published").gte("valid_until", day)
      .in("quote_id", part).order("id").range(a, b)))
      if (v.version > (latest.get(v.quote_id)?.version ?? 0)) latest.set(v.quote_id, { id: v.id, version: v.version, cents: Number(v.total_cents) });
  }
  const costs = new Map<string, number>();
  for (const part of chunks([...latest.values()].map((v) => v.id))) {
    for (const c of await fetchAll<Record<string, unknown>>((a, b) => db.from("quote_version_costs").select("*")
      .eq("workspace_id", ws).in("quote_version_id", part).order("quote_version_id").range(a, b))) {
      const total = ["supply_cents", "engraving_cents", "other_direct_cents", "packaging_cents", "freight_cost_cents"]
        .reduce((t, k) => t + Number(c[k] ?? 0), 0);
      if (total > 0 && !(c.pending_costs as string[] | null)?.length) costs.set(String(c.quote_version_id), total);
    }
  }
  const sums = new Map<string, { cents: number; cost: number | null }>();
  for (const q of quotes) {
    const v = latest.get(q.id);
    if (!v) continue;
    const prev = sums.get(q.opportunity_id) ?? { cents: 0, cost: 0 };
    const cost = costs.get(v.id);
    sums.set(q.opportunity_id, { cents: prev.cents + v.cents, cost: prev.cost === null || cost === undefined ? null : prev.cost + cost });
  }
  return new Map([...sums].map(([id, v]) => [id, {
    cents: v.cents,
    margin: v.cost === null || !v.cents ? null : { cents: v.cents - v.cost, bps: Math.round(((v.cents - v.cost) * 10_000) / v.cents) },
  }]));
}

export async function buildBriefing(db: SupabaseClient, ws: string, now = new Date()) {
  const space = must(await db.from("workspaces").select("id,timezone,commercial_rules").eq("id", ws).single()) as
    { id: string; timezone: string; commercial_rules: Record<string, unknown> };
  const settings = must(await db.from("radar_settings").select("channels,daily_capacity").eq("workspace_id", ws).maybeSingle()) as
    { channels: unknown; daily_capacity: number } | null;
  const timezone = parseBriefing(settings?.channels, space.timezone).timezone;
  const day = today(timezone, now);
  const freshness: Freshness[] = [], limitations: string[] = [];
  const counts: Record<string, number | null> = {};
  const risks: { text: string; href: string }[] = [];
  const candidates: Candidate[] = [];

  /** Fonte que falha vira "indisponível", nunca zero. */
  const section = async (source: string, fn: () => Promise<Omit<Freshness, "source">>) => {
    try { freshness.push({ source, ...await fn() }); }
    catch (e) {
      console.error(JSON.stringify({ level: "error", briefing: source, message: e instanceof Error ? e.message : String(e) }));
      freshness.push({ source, asOf: null, status: "indisponível", note: "não foi possível ler agora" });
    }
  };
  const read = now.toISOString();
  const latest = async (table: string, column: string) => (must(await db.from(table).select(column).eq("workspace_id", ws)
    .order(column, { ascending: false, nullsFirst: false }).limit(1)) as unknown as Record<string, string | null>[])[0]?.[column] ?? null;
  const asOf = (at: string | null) => ({ asOf: at ? new Date(at).toISOString() : null, status: at ? "ok" as const : "sem dados" as const });

  let goal: BriefingContent["goal"] = null;
  // Probabilidade só quando o histórico tem amostra; hipótese digitada não é calibração.
  let rate: { bps: number; n: number } | null = null;
  await section("Meta e pedidos", async () => {
    const g = await goalStatus(db, ws, now);
    goal = {
      month: g.month, targetCents: g.targetCents, targetSource: g.targetSource, closedCents: g.closedCents, gapCents: g.gapCents,
      orders: g.orders, expectedToDateCents: g.expectedToDateCents, requiredPerDayCents: g.requiredPerDayCents,
      remainingDays: g.businessDays.remaining, atRisk: g.closedCents < g.expectedToDateCents, openProposals: g.openProposals,
      forecastCents: g.scenarios.find((s) => s.key === "base")?.forecastCents ?? null,
    };
    limitations.push(...g.dataQuality);
    const closing = g.rates.proposalToOrder;
    if (closing.source === "history") rate = { bps: closing.value!, n: closing.n };
    if (g.targetSource === "default") limitations.push("Meta do mês não configurada: usando o valor padrão.");
    if (g.rates.proposalToOrder.source === "missing") limitations.push("Sem histórico suficiente para estimar chance de fechamento: a prioridade é uma pontuação por regras.");
    return { asOf: read, status: "ok" };
  });

  await section("Funil e atendimento", async () => {
    const waiting = await waitingLeads(db, ws, space.timezone, now);
    counts.waitingLeads = waiting.length;
    counts.overdueLeads = waiting.filter((l) => l.overdue).length;
    if (counts.overdueLeads) risks.push({ text: `${counts.overdueLeads} lead(s) fora do prazo de atendimento.`, href: "/atendimento" });
    const items = (await loadCentral(db, space, now)).filter((i) => i.opp);
    const value = await openValue(db, ws, day, items.map((i) => i.opp!.id));
    const risk = await revenueRisk(db, ws, timezone, now);
    if (risk.ids.length) risks.push({ text: `Possível perda de receita: ${risk.expiring.size} proposta(s) vencendo e ${risk.stalled.size} negócio(s) parado(s).`, href: "/funil" });
    for (const i of items) {
      const v = value.get(i.opp!.id);
      const until = risk.expiring.get(i.opp!.id);
      const extra = [
        ...(until ? [{ factor: "prazo", points: 25, reason: `Proposta vence em ${until.split("-").reverse().join("/")}: possível perda de receita` }] : []),
        ...(risk.stalled.has(i.opp!.id) ? [{ factor: "risco", points: 15, reason: "Negócio parado há mais de 14 dias: possível perda de receita" }] : []),
      ];
      const c = scoreOpportunity(i, v?.cents ?? 0, now, v?.margin ?? null, { rate, extra });
      if (c) candidates.push(c);
    }
    return { asOf: read, status: "ok" };
  });

  await section("Aprovações", async () => {
    const rows = must(await db.from("approvals").select("id,title").eq("workspace_id", ws).eq("status", "pending")
      .gt("expires_at", read).order("expires_at").limit(50)) as { id: string; title: string }[];
    counts.approvals = rows.length;
    for (const a of rows) candidates.push({
      key: `approval:${a.id}`, title: a.title, href: "/comando/aprovacoes", opportunityId: null, agentTaskId: null, dependency: null,
      reasons: [{ factor: "dependência", points: 40, reason: "Há trabalho parado esperando a sua decisão" }], nextAction: "Aprovar ou reprovar",
    });
    return { asOf: read, status: "ok" };
  });

  await section("Automações", async () => {
    const rows = must(await db.from("agent_tasks").select("id,title").eq("workspace_id", ws).eq("status", "failed")
      .gte("finished_at", new Date(now.getTime() - 7 * 86_400_000).toISOString()).order("finished_at", { ascending: false }).limit(20)) as { id: string; title: string }[];
    counts.failedTasks = rows.length;
    // Falha de Skill disparada pelo próprio plano volta no item de origem (replanejamento), não num item novo.
    const linked = rows.length ? await db.from("director_items").select("skill_task_id").eq("workspace_id", ws).in("skill_task_id", rows.map((r) => r.id)) : null;
    if (linked?.error && !missingTable(linked.error)) throw new Error(linked.error.message);
    const own = new Set((linked?.data ?? []).map((r) => r.skill_task_id as string));
    for (const t of rows.filter((r) => !own.has(r.id))) candidates.push({
      key: `agent:${t.id}`, title: t.title, href: `/agentes/${t.id}`, opportunityId: null, agentTaskId: t.id, dependency: null,
      reasons: [{ factor: "risco", points: 15, reason: "Execução de agente falhou nos últimos 7 dias" }], nextAction: "Reprocessar ou conferir o erro",
    });
    return { asOf: read, status: "ok" };
  });

  await section("Integrações", async () => {
    const rows = must(await db.from("connections").select("id,display_name,status").eq("workspace_id", ws).limit(100)) as
      { id: string; display_name: string | null; status: string }[];
    const broken = rows.filter((c) => c.status === "error");
    counts.brokenConnections = broken.length;
    if (broken.length) risks.push({ text: `${broken.length} integração(ões) com erro: dados dessas contas podem estar atrasados.`, href: "/configuracoes/conexoes" });
    for (const c of broken) candidates.push({
      key: `connection:${c.id}`, title: c.display_name || "Integração com erro", href: "/configuracoes/conexoes", opportunityId: null,
      agentTaskId: null, dependency: null, reasons: [{ factor: "risco", points: 30, reason: "Integração com erro pode perder leads" }], nextAction: "Reconectar",
    });
    return rows.length ? { asOf: read, status: broken.length ? "erro" : "ok" } : { asOf: null, status: "sem dados", note: "nenhuma integração conectada" };
  });

  await section("Mídia paga", async () => {
    const rows = must(await db.from("ad_metrics").select("day").eq("workspace_id", ws).neq("source", "demo")
      .order("day", { ascending: false }).limit(1)) as { day: string | Date }[];
    const last = rows[0] ? new Date(rows[0].day).toISOString().slice(0, 10) : null;
    const open = must(await db.from("ad_recommendations").select("id,title,campaign_id").eq("workspace_id", ws).eq("status", "open").limit(20)) as
      { id: string; title: string; campaign_id: string | null }[];
    counts.adRecommendations = open.length;
    for (const r of open) candidates.push({
      key: `ad:${r.id}`, title: r.title, href: r.campaign_id ? `/anuncios/${r.campaign_id}` : "/anuncios/recomendacoes", opportunityId: null,
      agentTaskId: null, dependency: null, reasons: [{ factor: "mídia", points: 15, reason: "Recomendação de campanha aguardando decisão" }],
      nextAction: "Decidir a recomendação",
    });
    if (!last) return { asOf: null, status: "sem dados" };
    const late = now.getTime() - Date.parse(`${last}T00:00:00Z`) > STALE_MEDIA_DAYS * 86_400_000;
    return { asOf: `${last}T00:00:00.000Z`, status: late ? "atrasado" : "ok" };
  });

  await section("Fontes e eventos", async () => {
    const failed = must(await db.from("signal_sources").select("id").eq("workspace_id", ws).eq("health", "error").limit(100)) as unknown[];
    const signals = await db.from("signals").select("id", { count: "exact", head: true }).eq("workspace_id", ws).eq("status", "new");
    if (signals.error) throw new Error(signals.error.message);
    counts.newSignals = signals.count ?? 0;
    if (failed.length) risks.push({ text: `${failed.length} fonte(s) com falha de coleta.`, href: "/sinais/fontes" });
    return { ...asOf(await latest("signals", "created_at")), ...(failed.length ? { status: "erro" as const } : {}) };
  });

  // Novidades relevantes, com teto por tipo para não tomar a capacidade do dia.
  const recent = new Date(now.getTime() - NEW_DAYS * 86_400_000).toISOString();
  const soon = new Date(now.getTime() + 30 * 86_400_000).toISOString().slice(0, 10);
  const item = (key: string, title: string, href: string, factor: string, points: number, reason: string, nextAction: string): Candidate =>
    ({ key, title, href, opportunityId: null, agentTaskId: null, dependency: null, reasons: [{ factor, points, reason }], nextAction });
  await section("Novidades do radar", async () => {
    const signals = must(await db.from("signals").select("id,company_name,priority,score,deadline_on,expires_on,fact_level")
      .eq("workspace_id", ws).eq("status", "new").is("opportunity_id", null).gte("created_at", recent).order("created_at", { ascending: false }).limit(200)) as
      { id: string; company_name: string; priority: number | null; score: number | null; deadline_on: string | Date | null; expires_on: string | Date | null; fact_level: string }[];
    const iso = (d: string | Date | null) => (d ? new Date(d).toISOString().slice(0, 10) : null);
    const relevant = signals.map((s) => ({ ...s, deadline: iso(s.deadline_on), rank: Math.max(s.priority ?? 0, s.score ?? 0) }))
      .filter((s) => (iso(s.expires_on) ?? day) >= day && (s.rank >= RELEVANT || (!!s.deadline && s.deadline >= day && s.deadline <= soon)))
      .sort((a, b) => b.rank - a.rank).slice(0, PER_KIND);
    for (const s of relevant) candidates.push(item(`signal:${s.id}`, `Sinal novo: ${s.company_name}`, "/sinais", "sinal", 20,
      `${s.fact_level === "confirmed" ? "Fato confirmado" : "Hipótese a confirmar"}${s.rank ? `, prioridade ${s.rank} de 100` : ""}${s.deadline ? `, prazo ${s.deadline.split("-").reverse().join("/")}` : ""}`,
      "Avaliar o sinal"));
    const sources = must(await db.from("signal_sources").select("id,name").eq("workspace_id", ws).eq("enabled", false).eq("health", "never_run")
      .gte("created_at", recent).order("created_at", { ascending: false }).limit(PER_KIND)) as { id: string; name: string }[];
    for (const s of sources) candidates.push(item(`source:${s.id}`, `Fonte nova: ${s.name}`, "/sinais/fontes", "fonte", 10,
      "Fonte cadastrada e ainda sem coleta", "Conferir os termos e decidir se liga"));
    // Evento dentro da antecedência de preparo dele.
    const events = must(await db.from("calendar_events").select("id,name,starts_on,lead_days,date_status").eq("workspace_id", ws).eq("active", true)
      .gte("starts_on", day).order("starts_on").limit(100)) as { id: string; name: string; starts_on: string | Date; lead_days: number; date_status: string }[];
    const due = events.map((e) => ({ ...e, on: new Date(e.starts_on).toISOString().slice(0, 10) }))
      .filter((e) => Date.parse(`${e.on}T00:00:00Z`) - e.lead_days * 86_400_000 <= Date.parse(`${day}T00:00:00Z`));
    // Evento que já tem plano sazonal é acompanhado pelos passos da campanha.
    const plans = due.length ? await db.from("seasonal_plans").select("calendar_event_id").eq("workspace_id", ws).in("calendar_event_id", due.map((e) => e.id)) : null;
    if (plans?.error && !missingSeasonal(plans.error)) throw new Error(plans.error.message);
    const planned = new Set((plans?.data ?? []).map((p) => p.calendar_event_id as string));
    for (const e of due.filter((x) => !planned.has(x.id)).slice(0, PER_KIND)) candidates.push(item(`event:${e.id}`, `Evento no prazo de preparo: ${e.name}`, "/calendario", "evento", 15,
      `Começa em ${e.on.split("-").reverse().join("/")}${e.date_status === "confirmed" ? "" : " (data estimada)"}`, "Planejar a abordagem do evento"));
    return { asOf: read, status: "ok" };
  });

  await section("Sazonal", async () => {
    let steps: Awaited<ReturnType<typeof dueSteps>>;
    try { steps = await dueSteps(db, ws, day); }
    catch (e) {
      if (!missingSeasonal(e as { code?: string; message: string })) throw e;
      return { asOf: null, status: "sem dados" };
    }
    for (const s of steps) candidates.push({
      key: `season:${s.id}`, title: s.title, href: "/calendario/campanhas", opportunityId: null, agentTaskId: null, dependency: null,
      reasons: [{ factor: "prazo", points: 30, reason: "Passo de campanha sazonal no prazo ou atrasado" }], nextAction: "Cumprir o passo da campanha",
    });
    return { asOf: read, status: "ok" };
  });

  await section("Recompra", async () => {
    const rows = must(await db.from("retention_actions").select("id,title,opportunity_id").eq("workspace_id", ws).eq("status", "open")
      .lte("due_on", day).order("due_on").limit(20)) as { id: string; title: string; opportunity_id: string | null }[];
    counts.repurchase = rows.length;
    for (const r of rows) candidates.push({
      key: `retention:${r.id}`, title: r.title, href: r.opportunity_id ? `/funil/${r.opportunity_id}` : "/carteira", opportunityId: r.opportunity_id,
      agentTaskId: null, dependency: null, reasons: [{ factor: "recompra", points: 25, reason: "Cliente no momento sugerido de recompra ou recuperação" }],
      nextAction: "Fazer contato de recompra",
    });
    return { asOf: read, status: "ok" };
  });

  // Só categoria, urgência e canal: texto e autor não são copiados para o plano.
  const absent = (e: { code?: string; message: string }) => {
    if (!missingSeasonal(e)) throw new Error(e.message);
    return { asOf: null, status: "sem dados" as const };
  };
  await section("Reputação", async () => {
    const r = await db.from("feedback_items").select("id,category,urgency,due_at").eq("workspace_id", ws)
      .in("status", ["new", "in_progress"]).in("sentiment", ["negative", "mixed"]).order("received_on", { ascending: false }).limit(100);
    if (r.error) return absent(r.error);
    const rows = r.data as { id: string; category: Category; urgency: keyof typeof URGENCY; due_at: string | null }[];
    counts.negativeFeedback = rows.length;
    if (rows.length) risks.push({ text: `${rows.length} feedback(s) negativo(s) ou misto(s) em aberto.`, href: "/carteira/feedback" });
    for (const p of await patterns(db, ws, day))
      risks.push({ text: `${p.count} relatos sobre "${CATEGORIES[p.category]}" em 90 dias (causa possível, a apurar).`, href: "/carteira/feedback" });
    for (const f of rows) {
      const late = !!f.due_at && new Date(f.due_at) < now;
      candidates.push({
        key: `feedback:${f.id}`, title: `Feedback negativo: ${CATEGORIES[f.category]} (urgência ${URGENCY[f.urgency].toLowerCase()})`,
        href: `/carteira/feedback/${f.id}`, opportunityId: null, agentTaskId: null, dependency: null,
        reasons: [{ factor: "reputação", points: { high: 45, medium: 30, low: 15 }[f.urgency], reason: "Reclamação em aberto (sentimento inferido por regras)" },
          ...(late ? [{ factor: "urgência", points: 20, reason: "Prazo de resolução vencido" }] : [])],
        nextAction: "Tratar e registrar a resolução",
      });
    }
    return { asOf: read, status: "ok" };
  });

  // Só data e quantidade: o texto da reunião não é copiado para o plano.
  await section("Reuniões", async () => {
    const r = await db.from("meetings").select("id,held_on,status,facts").eq("workspace_id", ws).in("status", ["extracted", "applied"])
      .gte("held_on", new Date(now.getTime() - MEETING_DAYS * 86_400_000).toISOString().slice(0, 10))
      .order("held_on", { ascending: false }).limit(50);
    if (r.error) return absent(r.error);
    const rows = r.data as { id: string; held_on: string | Date; status: string; facts: { id: string; kind: string; status: string }[] }[];
    const ids = rows.flatMap((m) => m.facts.filter((f) => f.status === "approved").map((f) => f.id));
    const open = new Map<string, boolean>();
    for (const part of chunks(ids))
      for (const t of must(await db.from("tasks").select("id,done_at").eq("workspace_id", ws).in("id", part)) as { id: string; done_at: string | null }[])
        open.set(t.id, !t.done_at);
    let pending = 0;
    for (const m of rows) {
      // Tarefa criada da reunião usa o id do fato; pendência aprovada sem tarefa também conta.
      const n = m.facts.filter((f) => f.status === "approved" && (open.get(f.id) ?? f.kind === "pending")).length;
      const review = m.status === "extracted";
      if (!review && !n) continue;
      pending++;
      const on = new Date(m.held_on).toISOString().slice(0, 10).split("-").reverse().join("/");
      candidates.push(item(`meeting:${m.id}`, `Reunião de ${on}: ${review ? "revisão pendente" : `${n} pendência(s) em aberto`}`,
        `/reunioes/${m.id}`, "reunião", 25, review ? "Fatos separados e ainda não revisados" : "Compromissos ou pendências sem conclusão",
        review ? "Revisar os fatos" : "Tratar as pendências"));
    }
    counts.meetingsPending = pending;
    return { asOf: read, status: "ok" };
  });

  await section("Fiscal de qualidade", async () => {
    // Retida continua aparecendo até alguém revisar; o alerta vale por 7 dias.
    const r = await db.from("quality_findings").select("id,channel").eq("workspace_id", ws).eq("status", "open").order("created_at").limit(200);
    if (r.error) return absent(r.error);
    const warned = await db.from("quality_findings").select("id").eq("workspace_id", ws).eq("status", "warned")
      .gte("created_at", new Date(now.getTime() - 7 * 86_400_000).toISOString()).limit(200);
    if (warned.error) return absent(warned.error);
    const held = r.data as { id: string; channel: string }[];
    counts.qualityHeld = held.length;
    counts.qualityWarnings = warned.data.length;
    if (held.length) risks.push({ text: `Fiscal de qualidade: ${held.length} mensagem(ns) retida(s) aguardando revisão.`, href: "/configuracoes/qualidade" });
    if (warned.data.length) risks.push({ text: `Fiscal de qualidade: ${warned.data.length} mensagem(ns) com alerta nos últimos 7 dias.`, href: "/configuracoes/qualidade" });
    for (const f of held) candidates.push({
      key: `quality:${f.id}`, title: `Mensagem retida pelo fiscal de qualidade (${f.channel})`, href: "/configuracoes/qualidade",
      opportunityId: null, agentTaskId: null, dependency: null,
      reasons: [{ factor: "qualidade", points: 35, reason: "Mensagem parada até a revisão de uma pessoa" }], nextAction: "Revisar o achado",
    });
    return { asOf: read, status: "ok" };
  });

  if (goal && (goal as NonNullable<BriefingContent["goal"]>).atRisk)
    risks.unshift({ text: "Pedidos fechados abaixo do esperado para o dia do mês.", href: "/resultados" });
  const noMargin = candidates.filter((c) => c.reasons.some((r) => r.factor === "margem" && r.reason.endsWith("não informada"))).length;
  if (noMargin) limitations.push(`Margem não informada em ${noMargin} oportunidade(s) com proposta aberta: não pesa na prioridade delas.`);

  const rejected = await db.from("director_items").select("key").eq("workspace_id", ws).eq("status", "rejected")
    .gte("day", new Date(now.getTime() - REJECT_DAYS * 86_400_000).toISOString().slice(0, 10)).lt("day", day).limit(1000);
  if (rejected.error && !missingTable(rejected.error)) throw new Error(rejected.error.message);
  const skip = new Set((rejected.data ?? []).map((r) => r.key as string));
  const ranked = candidates.filter((c) => !skip.has(c.key)).sort((a, b) => total(b) - total(a) || a.key.localeCompare(b.key));
  const capacity = settings?.daily_capacity ?? 20;
  const content: BriefingContent = {
    day, generatedAt: read, timezone, goal, counts, risks, freshness, limitations: [...new Set(limitations)],
    omitted: Math.max(0, ranked.length - capacity),
  };
  return { content, plan: ranked.slice(0, capacity) };
}

/** Última decisão anterior de cada item do plano de hoje; tarefa já concluída não acompanha. */
async function carried(db: SupabaseClient, ws: string, day: string, keys: string[]) {
  type Prior = { key: string; status: string; note: string | null; round: number; crm_task_id: string | null; skill_task_id: string | null;
    decided_by: string | null; decided_at: string | null };
  const last = new Map<string, Prior>();
  if (keys.length) for (const r of must(await db.from("director_items")
    .select("key,status,note,round,crm_task_id,skill_task_id,decided_by,decided_at").eq("workspace_id", ws).lt("day", day)
    .in("key", keys).order("day", { ascending: false }).limit(1000)) as Prior[])
    if (!last.has(r.key)) last.set(r.key, r);
  const tasks = [...last.values()].flatMap((p) => p.crm_task_id ?? []);
  const done = new Set(tasks.length ? (must(await db.from("tasks").select("id").eq("workspace_id", ws).in("id", tasks)
    .not("done_at", "is", null)) as { id: string }[]).map((t) => t.id) : []);
  return [...last.values()].filter((p) => CARRIED.includes(p.status) && !(p.crm_task_id && done.has(p.crm_task_id)));
}

/** Grava o briefing do dia. Refazer atualiza números e pontuação, nunca a decisão já tomada. Null sem a migração. */
export async function generateBriefing(db: SupabaseClient, ws: string, now = new Date()) {
  const { content, plan } = await buildBriefing(db, ws, now);
  const previous = await loadBriefing(db, ws, "daily", content.day);
  content.baseline = previous?.content.baseline ?? content.goal;
  if (!await saveBriefing(db, ws, "daily", content.day, content)) return null;
  // Sugestão de conteúdo é complemento: falhar não derruba o plano do dia.
  await suggestEditorial(db, ws, content.day, { goalAtRisk: !!content.goal?.atRisk })
    .catch((e) => console.error(JSON.stringify({ level: "error", briefing: "Calendário editorial", message: e instanceof Error ? e.message : String(e) })));
  const keys = new Set(plan.map((c) => c.key));
  const old = must(await db.from("director_items").select("id,key,status,note,next_action,dependency").eq("workspace_id", ws).eq("day", content.day).limit(1000)) as
    { id: string; key: string; status: string; note: string | null; next_action: string; dependency: string | null }[];
  const replanned = new Map(old.filter((i) => i.note?.startsWith(REPLANNED)).map((i) => [i.key, i]));
  // Fonte que não respondeu não apaga o que já estava no plano.
  const partial = content.freshness.some((f) => f.status === "indisponível");
  const gone = partial ? [] : old.filter((i) => i.status === "suggested" && !keys.has(i.key)).map((i) => i.id);
  if (gone.length) must(await db.from("director_items").delete().eq("workspace_id", ws).in("id", gone).eq("status", "suggested"));
  if (plan.length) {
    const fresh = [...keys].filter((k) => !old.some((i) => i.key === k));
    const prior = await carried(db, ws, content.day, fresh);
    must(await db.from("director_items").upsert(plan.map((c) => ({
      workspace_id: ws, day: content.day, key: c.key, title: c.title.slice(0, 300), href: c.href, opportunity_id: c.opportunityId,
      agent_task_id: c.agentTaskId, score: total(c), reasons: c.reasons, next_action: replanned.get(c.key)?.next_action ?? c.nextAction.slice(0, 300),
      dependency: replanned.has(c.key) ? replanned.get(c.key)!.dependency : c.dependency,
    })), { onConflict: "workspace_id,day,key" }));
    for (const { key, ...decision } of prior)
      must(await db.from("director_items").update(decision).eq("workspace_id", ws).eq("day", content.day).eq("key", key).eq("status", "suggested"));
  }
  return { day: content.day, items: plan.length };
}
