/** Agentes "market" e "research". Nascem desligados; leem a base, as fontes permitidas e, com chave, pesquisam na web. */
import { today } from "@/lib/format";
import type { AgentContext, AgentHandler } from "@/modules/agents/types";
import { addDays } from "@/modules/radar/deadline";
import { fold } from "@/modules/radar/match";
import { refreshSignals } from "@/modules/signals/service";
import { KIND_LABEL, type Kind } from "@/modules/signals/signal";
import { prospectFrom } from "./calendar";
import { runSignalSource } from "./collect";
import { runResearch, saveFoundItems, suggestQueries } from "./research";
import { inPriorityRegion } from "./rules";
import { discoverFromHistory, discoverSources, REQUEST_PREFIX } from "./sources";
import type { SearchDeps } from "./web-search";

const rows = <T>(r: { data: T[] | null; error: { message: string } | null }) => {
  if (r.error) throw new Error(r.error.message);
  return r.data ?? [];
};
const MAX_SOURCES = 5;

async function sweep(ctx: AgentContext) {
  const day = today(ctx.workspace.timezone);
  const collected = await ctx.tool("sources.fetch", async () => {
    const due = rows(await ctx.db.from("signal_sources").select("id,name").eq("workspace_id", ctx.workspaceId)
      .eq("enabled", true).eq("collection_allowed", true).in("kind", ["rss", "page"]).neq("health", "disabled")
      .or(`next_run_at.is.null,next_run_at.lte.${new Date().toISOString()}`).limit(MAX_SOURCES));
    const out: { name: string; status: string; message: string }[] = [];
    for (const s of due) out.push({ name: s.name, ...(await runSignalSource(ctx.db, ctx.workspaceId, s.id)) });
    return out;
  });
  const suggested = await ctx.tool("sources.fetch", () => discoverFromHistory(ctx.db, ctx.workspaceId));
  const maintenance = await ctx.tool("signals.save", () => refreshSignals(ctx.db, ctx.workspaceId));
  const upcoming = await ctx.tool("calendar.read", async () => {
    const events = rows(await ctx.db.from("calendar_events").select("name,year,month,starts_on,lead_days,date_status,source_url")
      .eq("workspace_id", ctx.workspaceId).eq("active", true).gte("year", Number(day.slice(0, 4))).limit(500));
    return events.map((e) => ({ ...e, prospect: prospectFrom(e).date }))
      .filter((e) => e.prospect <= addDays(day, 30) && (e.starts_on ?? `${e.year}-${String(e.month).padStart(2, "0")}-28`) >= day)
      .sort((a, b) => a.prospect.localeCompare(b.prospect)).slice(0, 20);
  });
  const failed = collected.filter((c) => c.status === "error").length;
  return {
    summary: `${collected.length} fonte(s) coletada(s), ${failed} com falha; ${maintenance.expired} sinal(is) expirado(s); ` +
      `${upcoming.length} data(s) do calendário para prospectar; ${suggested} fonte(s) sugerida(s).`,
    output: { collected, maintenance, upcoming },
    evidence: upcoming.filter((e) => e.source_url).slice(0, 10).map((e) => ({ label: e.name, url: e.source_url })),
    needsHuman: failed ? "conferir as fontes com falha em Sinais > Fontes."
      : suggested ? "aprovar ou rejeitar as fontes sugeridas em Sinais > Fontes." : undefined,
  };
}

export type SearchFactory = (ctx: AgentContext) => Promise<SearchDeps | null>;
const serverSearch: SearchFactory = async (ctx) => {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  const { searchDeps } = await import("./research-deps");
  return searchDeps(ctx.workspaceId, { agent: "research", limit: (ctx.settings?.ai_monthly_token_limit as number | null | undefined) ?? null });
};

async function discoveryDue(ctx: AgentContext, day: string) {
  const last = await ctx.db.from("research_runs").select("id").eq("workspace_id", ctx.workspaceId)
    .like("request", `${REQUEST_PREFIX}%`).gte("created_at", `${addDays(day, -7)}T00:00:00-03:00`).limit(1);
  // Sem histórico não se descobre: a pesquisa paga já fica bloqueada adiante.
  return !last.error && !last.data.length;
}

/** Uma pesquisa por execução: a do pedido ou, com o perfil ideal confirmado, a do dia. Os achados vão para revisão. */
async function searchWeb(ctx: AgentContext, input: Record<string, unknown>, factory: SearchFactory) {
  const s = (ctx.settings ?? {}) as Parameters<typeof suggestQueries>[0] & { icp_confirmed_at?: string | null };
  const day = today(ctx.workspace.timezone);
  const suggested = s.icp_confirmed_at ? suggestQueries(s, 12) : [];
  const request = typeof input.query === "string" && input.query.trim() ? input.query
    : suggested.length ? suggested[Math.floor(Date.parse(day) / 86_400_000) % suggested.length] : null;
  if (!request) return { note: "Pesquisa na web não feita: sem pedido e sem perfil ideal confirmado.", sources: [] };
  const deps = await factory(ctx);
  if (!deps) return { note: "Pesquisa na web não configurada: falta ANTHROPIC_API_KEY.", sources: [] };
  // Uma vez por semana a pesquisa do dia procura fontes novas em vez de empresas (mesma cota).
  if (!input.query && await discoveryDue(ctx, day)) {
    const found = await ctx.tool("web.search", () => discoverSources({ db: ctx.db, workspaceId: ctx.workspaceId, userId: null, search: deps }, s));
    return { note: "error" in found ? `Descoberta de fontes: ${found.error}` : `Descoberta de fontes: ${found.added} nova(s) para aprovar.`,
      sources: [] };
  }
  const result = await ctx.tool("web.search", () => runResearch(
    { db: ctx.db, workspaceId: ctx.workspaceId, userId: null, today: day, search: deps, profile: s.icp ?? "" }, request));
  if ("error" in result) return { note: `Pesquisa na web: ${result.error}`, sources: [] };
  const added = result.items.length
    ? await ctx.tool("signals.save", () => saveFoundItems(ctx.db, ctx.workspaceId, result.items)) : 0;
  return {
    note: `Pesquisa na web "${request}": ${added} sinal(is) novo(s) para revisar.`, added,
    sources: result.items.map((c) => ({ label: c.companyName, url: c.sourceUrl })),
  };
}

async function research(ctx: AgentContext, input: Record<string, unknown>, factory: SearchFactory) {
  const s = (ctx.settings ?? {}) as { icp?: string | null; icp_confirmed_at?: string | null; segments?: string[]; regions?: string[]; priority_zones?: string[] };
  const data = await ctx.tool("companies.read", async () => {
    const signals = rows(await ctx.db.from("signals").select("company_name,company_id,kind,city,zone,region,source_url,priority")
      .eq("workspace_id", ctx.workspaceId).in("status", ["new", "needs_review"])
      .order("priority", { ascending: false, nullsFirst: false }).limit(300));
    const companies = rows(await ctx.db.from("companies").select("id,name,city,zone,segment").eq("workspace_id", ctx.workspaceId).limit(1000));
    return { signals, companies };
  });
  const segments = (s.segments ?? []).map(fold);
  const byId = new Map(data.companies.map((c) => [c.id as string, c]));
  const found = new Map<string, { company: string; reasons: string[]; url: string | null }>();
  for (const signal of data.signals) {
    const company = signal.company_id ? byId.get(signal.company_id) : undefined;
    const reasons: string[] = [];
    if (inPriorityRegion({ city: signal.city ?? company?.city, zone: signal.zone ?? company?.zone, region: signal.region }, s))
      reasons.push("região prioritária");
    if (company?.segment && segments.some((g) => fold(company.segment).includes(g))) reasons.push("segmento do perfil");
    // Só entra quem tem encaixe no perfil: localizar empresa não a torna lead.
    if (!reasons.length || found.has(fold(signal.company_name))) continue;
    found.set(fold(signal.company_name), { company: signal.company_name, url: signal.source_url,
      reasons: [KIND_LABEL[signal.kind as Kind], ...reasons] });
  }
  const list = [...found.values()].slice(0, 30);
  const web = await searchWeb(ctx, input, factory);
  const noProfile = !segments.length && !(s.regions?.length || s.priority_zones?.length);
  return {
    summary: (noProfile ? "Sem segmentos ou regiões no perfil ideal: nada foi classificado."
      : `${list.length} empresa(s) com sinal e aderência ao perfil${s.icp_confirmed_at ? "" : " (perfil ideal ainda não confirmado)"}.`) + ` ${web.note}`,
    output: { companies: list, web: web.sources },
    evidence: [...web.sources, ...list.map((c) => ({ label: c.company, url: c.url }))].filter((e) => e.url).slice(0, 10),
    needsHuman: noProfile ? "cadastrar segmentos e regiões do cliente ideal." : list.length || web.sources.length ? "revisar os sinais dessas empresas." : undefined,
  };
}

export const researchAgent = (factory: SearchFactory = serverSearch): AgentHandler =>
  ({ agent: "research", kind: "research.icp", title: "Empresas com sinal dentro do perfil ideal", standalone: true,
    // A pesquisa na web pode levar até 240 s; o resto é folga para ler e gravar.
    minSeconds: 260,
    run: (ctx, input) => research(ctx, input, factory) });

export const agents: AgentHandler[] = [
  { agent: "market", kind: "market.sweep", title: "Varrer fontes, prazos e calendário", standalone: true, run: sweep },
  researchAgent(),
];
