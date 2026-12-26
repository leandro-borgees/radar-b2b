/**
 * Briefing determinístico do diretor (sem IA): meta, riscos, frescor das fontes e plano do dia.
 * `db` é o cliente service_role. Sem a migração 0032 nada é gravado e as leituras devolvem vazio.
 */
import { dueSteps, missingTable as missingSeasonal } from "@/modules/seasonal/due";
import type { SupabaseClient } from "@supabase/supabase-js";
import { today } from "@/lib/format";
import { waitingLeads } from "@/modules/crm/lead-alert";
import { loadCentral } from "@/app/(app)/hoje/data";
import { goalStatus } from "@/modules/reports/goal";
import { chunks, fetchAll } from "@/modules/reports/fetch";
import { missingTable } from "@/modules/reports/sales";
import { parseBriefing } from "./config";
import { scoreOpportunity, total, type Candidate } from "./score";
import type { Review } from "./review";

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
};
export type Stored = { period_start: string; content: BriefingContent; updated_at: string };

/** Itens rejeitados não voltam ao plano por este tempo. */
const REJECT_DAYS = 7;
const STALE_MEDIA_DAYS = 3;
/** Decisões que acompanham o item de um dia para o outro, enquanto ele continuar pendente. */
const CARRIED = ["approved", "taken_over", "paused", "returned"];
const must = <T>(r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};

export async function loadBriefing(db: SupabaseClient, ws: string, kind: "daily" | "weekly" = "daily", period?: string) {
  let query = db.from("director_briefings").select("period_start,content,updated_at").eq("workspace_id", ws).eq("kind", kind);
  if (period) query = query.eq("period_start", period);
  const { data, error } = await query.order("period_start", { ascending: false }).limit(1);
  if (error) {
    if (missingTable(error)) return null;
    throw new Error(error.message);
  }
  return (data?.[0] ?? null) as Stored | null;
}

export async function saveBriefing(db: SupabaseClient, ws: string, kind: "daily" | "weekly", period: string, content: BriefingContent) {
  const { error } = await db.from("director_briefings").upsert(
    { workspace_id: ws, kind, period_start: period, content, updated_at: content.generatedAt },
    { onConflict: "workspace_id,kind,period_start" });
  if (error && !missingTable(error)) throw new Error(error.message);
  return !error;
}

/** Valor líquido das propostas publicadas e ainda válidas, por oportunidade. */
async function openValue(db: SupabaseClient, ws: string, day: string, ids: string[]) {
  const value = new Map<string, number>();
  const quotes: { id: string; opportunity_id: string }[] = [];
  for (const part of chunks(ids))
    quotes.push(...await fetchAll<{ id: string; opportunity_id: string }>((a, b) => db.from("quotes").select("id,opportunity_id")
      .eq("workspace_id", ws).in("opportunity_id", part).order("id").range(a, b)));
  const latest = new Map<string, { version: number; cents: number }>();
  for (const part of chunks(quotes.map((q) => q.id))) {
    for (const v of await fetchAll<{ quote_id: string; version: number; total_cents: number }>((a, b) => db.from("quote_versions")
      .select("quote_id,version,total_cents").eq("workspace_id", ws).eq("status", "published").gte("valid_until", day)
      .in("quote_id", part).order("id").range(a, b)))
      if (v.version > (latest.get(v.quote_id)?.version ?? 0)) latest.set(v.quote_id, { version: v.version, cents: Number(v.total_cents) });
  }
  for (const q of quotes) if (latest.has(q.id)) value.set(q.opportunity_id, (value.get(q.opportunity_id) ?? 0) + latest.get(q.id)!.cents);
  return value;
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
  await section("Meta e pedidos", async () => {
    const g = await goalStatus(db, ws, now);
    goal = {
      month: g.month, targetCents: g.targetCents, targetSource: g.targetSource, closedCents: g.closedCents, gapCents: g.gapCents,
      orders: g.orders, expectedToDateCents: g.expectedToDateCents, requiredPerDayCents: g.requiredPerDayCents,
      remainingDays: g.businessDays.remaining, atRisk: g.closedCents < g.expectedToDateCents, openProposals: g.openProposals,
      forecastCents: g.scenarios.find((s) => s.key === "base")?.forecastCents ?? null,
    };
    limitations.push(...g.dataQuality);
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
    for (const i of items) {
      const c = scoreOpportunity(i, value.get(i.opp!.id) ?? 0, now);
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
    for (const t of rows) candidates.push({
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

  if (goal && (goal as NonNullable<BriefingContent["goal"]>).atRisk)
    risks.unshift({ text: "Pedidos fechados abaixo do esperado para o dia do mês.", href: "/resultados" });
  limitations.push("Margem não entra na prioridade: considere-a ao conceder desconto.");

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
  const keys = new Set(plan.map((c) => c.key));
  const old = must(await db.from("director_items").select("id,key,status").eq("workspace_id", ws).eq("day", content.day).limit(1000)) as
    { id: string; key: string; status: string }[];
  // Fonte que não respondeu não apaga o que já estava no plano.
  const partial = content.freshness.some((f) => f.status === "indisponível");
  const gone = partial ? [] : old.filter((i) => i.status === "suggested" && !keys.has(i.key)).map((i) => i.id);
  if (gone.length) must(await db.from("director_items").delete().eq("workspace_id", ws).in("id", gone).eq("status", "suggested"));
  if (plan.length) {
    const fresh = [...keys].filter((k) => !old.some((i) => i.key === k));
    const prior = await carried(db, ws, content.day, fresh);
    must(await db.from("director_items").upsert(plan.map((c) => ({
      workspace_id: ws, day: content.day, key: c.key, title: c.title.slice(0, 300), href: c.href, opportunity_id: c.opportunityId,
      agent_task_id: c.agentTaskId, score: total(c), reasons: c.reasons, next_action: c.nextAction.slice(0, 300), dependency: c.dependency,
    })), { onConflict: "workspace_id,day,key" }));
    for (const { key, ...decision } of prior)
      must(await db.from("director_items").update(decision).eq("workspace_id", ws).eq("day", content.day).eq("key", key).eq("status", "suggested"));
  }
  return { day: content.day, items: plan.length };
}
