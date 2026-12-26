/**
 * Ciclo comercial do diretor: um grafo durável em agent_tasks (parent_task_id = o ciclo, depends_on = ordem).
 * plano do dia e da semana -> descoberta -> aceite dos sinais aptos -> enriquecimento -> qualidade -> score -> abordagem -> cadência;
 * em paralelo, atendimento, mídia, criação, parcerias, compras públicas e retenção; depois análise e consolidação.
 * As dependências só apontam para tarefas já criadas, então não há como formar ciclo; nenhuma etapa cria outro ciclo.
 */
import { today } from "@/lib/format";
import { pendingLeads } from "@/modules/attendance/jobs";
import { needsEnrichment, unchecked } from "@/modules/contacts/classify";
import { loadContacts } from "@/modules/contacts/find";
import { isProtected } from "@/modules/crm/service";
import { inPriorityRegion } from "@/modules/intel/rules";
import { fold } from "@/modules/radar/match";
import { acceptSignal } from "@/modules/signals/service";
import { createTask, type NewTask } from "./runtime";
import type { AgentContext, AgentHandler } from "./types";

export const CYCLE_KIND = "director.cycle";
/** Limites por ciclo: o excedente fica para o próximo. */
export const MAX_ACCEPT = 10;
export const MIN_CONFIDENCE = 70;

const must = <T>(r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};

async function enabledAgents(ctx: AgentContext) {
  const rows = must(await ctx.db.from("agent_configs").select("agent").eq("workspace_id", ctx.workspaceId).eq("enabled", true));
  return new Set((rows as { agent: string }[] | null ?? []).map((r) => r.agent));
}

type Step = Pick<NewTask, "agent" | "kind" | "title" | "createdBy" | "priority" | "dedupeKey"> & { key: string; input?: Record<string, unknown> };

/**
 * Frentes paralelas: rodam os executores existentes (só leitura, rascunho e sugestão; nada sai do Radar).
 * Opcionais: a falha de uma não derruba o ciclo.
 */
const SIDE: Step[] = [
  { key: "traffic", agent: "traffic", kind: "analyze", title: "Analisar mídia dos últimos 30 dias", priority: 50 },
  { key: "creative", agent: "creative", kind: "creative.draft", title: "Rascunhar material dos briefings sem peça", priority: 40 },
  { key: "partners", agent: "partners", kind: "partners.discover", title: "Localizar potenciais parceiros na base", priority: 35 },
  { key: "tenders", agent: "tenders", kind: "tenders.scan", title: "Buscar editais no PNCP", priority: 35 },
  { key: "retention", agent: "retention", kind: "retention.scan", title: "Sugerir pós-venda, recompra e recuperação", priority: 45 },
];

/** Cria uma etapa (idempotente). Cada criação passa por ctx.tool: cancelar ou pausar interrompe o plano no meio. */
const node = async (ctx: AgentContext, cycle: string, step: Step, dependsOn: string[]) =>
  (await ctx.tool("tasks.create", () => createTask(ctx.db, ctx.workspaceId, {
    agent: step.agent, kind: step.kind, title: step.title, createdBy: step.createdBy, priority: step.priority,
    input: { ...step.input, cycle }, dependsOn, parentTaskId: cycle, dedupeKey: step.dedupeKey ?? `cycle:${cycle}:${step.key}`,
  }))).id;

async function creator(ctx: AgentContext, id: string) {
  const row = must(await ctx.db.from("agent_tasks").select("created_by").eq("workspace_id", ctx.workspaceId).eq("id", id).maybeSingle());
  return (row as { created_by: string | null } | null)?.created_by ?? null;
}

const plan: AgentHandler = {
  agent: "director", kind: CYCLE_KIND, title: "Ciclo comercial completo", standalone: true,
  async run(ctx, input) {
    if (input.cycle) throw new Error("Um ciclo não cria outro ciclo.");
    const on = await ctx.tool("tasks.read", () => enabledAgents(ctx));
    const cycle = ctx.taskId;
    const createdBy = await creator(ctx, cycle);
    const skipped: string[] = [];
    // Cada etapa depende da anterior que existir.
    let previous: string[] = [];
    const add = async (step: Step) => {
      if (step.agent !== "director" && !on.has(step.agent)) { skipped.push(`${step.title}: agente desligado`); return; }
      previous = [await node(ctx, cycle, step, previous)];
    };
    await add({ key: "plan", agent: "director", kind: "director.plan", title: "Planejar o dia e a semana", priority: 85, createdBy, input: { optional: true } });
    await add({ key: "market", agent: "market", kind: "market.sweep", title: "Descobrir sinais nas fontes", priority: 80 });
    await add({ key: "research", agent: "research", kind: "research.icp", title: "Conferir aderência ao perfil", priority: 75 });
    await add({ key: "accept", agent: "research", kind: "research.accept", title: "Aceitar sinais aptos", priority: 70 });
    await add({ key: "dispatch", agent: "director", kind: "director.dispatch", title: "Distribuir as próximas etapas", priority: 65, createdBy });
    const s = ctx.settings ?? {};
    return {
      summary: `Plano criado.${skipped.length ? ` ${skipped.length} etapa(s) fora por agente desligado.` : ""}`,
      output: {
        day: today(ctx.workspace.timezone), skipped,
        objectives: { goals: s.goals ?? null, segments: s.segments ?? [], regions: s.regions ?? [], dailyCapacity: s.daily_capacity ?? 20 },
      },
    };
  },
};

type Signal = {
  id: string; company_id: string | null; company_name: string; city: string | null; zone: string | null; region: string | null;
  fact_level: string; confidence: number | null; priority: number | null; status: string;
};

const accept: AgentHandler = {
  agent: "research", kind: "research.accept", title: "Aceitar sinais aptos",
  async run(ctx) {
    const s = (ctx.settings ?? {}) as { segments?: string[]; regions?: string[]; priority_zones?: string[] };
    const segments = (s.segments ?? []).map(fold);
    if (!segments.length && !s.regions?.length && !s.priority_zones?.length) {
      return { summary: "Perfil ideal sem segmentos nem regiões: nenhum sinal pode ser considerado apto.",
        needsHuman: "cadastrar segmentos e regiões em Configurar o Radar e reprocessar.", blocking: true };
    }
    const { apt, doubtful } = await ctx.tool("companies.read", async () => {
      const signals = must(await ctx.db.from("signals")
        .select("id,company_id,company_name,city,zone,region,fact_level,confidence,priority,status").eq("workspace_id", ctx.workspaceId)
        .in("status", ["new", "needs_review"]).order("priority", { ascending: false, nullsFirst: false }).limit(300)) as Signal[];
      const companies = must(await ctx.db.from("companies").select("id,city,zone,segment").eq("workspace_id", ctx.workspaceId).limit(1000)) as
        { id: string; city: string | null; zone: string | null; segment: string | null }[];
      const byId = new Map(companies.map((c) => [c.id, c]));
      const apt: Signal[] = [];
      let doubtful = 0;
      for (const signal of signals) {
        const company = signal.company_id ? byId.get(signal.company_id) : undefined;
        const fits = inPriorityRegion({ city: signal.city ?? company?.city, zone: signal.zone ?? company?.zone, region: signal.region }, s)
          || Boolean(company?.segment && segments.some((g) => fold(company.segment!).includes(g)));
        if (!fits) continue;
        const sure = signal.status === "new" && (signal.fact_level === "confirmed" || (signal.confidence ?? 0) >= MIN_CONFIDENCE);
        if (sure) apt.push(signal); else doubtful++;
      }
      return { apt: apt.slice(0, MAX_ACCEPT), doubtful };
    });

    const waiting = doubtful ? `${doubtful} sinal(is) sem confiança suficiente para triar em Sinais.` : "";
    if (!ctx.manual && ctx.autonomy !== "execute") {
      return { summary: `${apt.length} sinal(is) apto(s); nada foi gravado.`, output: { companies: [] },
        needsHuman: apt.length || doubtful ? `aceitar os sinais em Sinais, ou dar autonomia de execução à Pesquisa. ${waiting}`.trim() : undefined };
    }
    const companies = new Set<string>();
    let accepted = 0, review = 0, blocked = 0;
    if (apt.length) {
      const owner = must(await ctx.db.from("memberships").select("user_id").eq("workspace_id", ctx.workspaceId)
        .eq("role", "owner").is("revoked_at", null).limit(1)) as { user_id: string }[];
      if (!owner.length) throw new Error("Operação sem proprietário ativo.");
      for (const signal of apt) {
        const r = await ctx.tool("companies.write", () => acceptSignal(ctx.db, ctx.workspace, owner[0].user_id, signal.id));
        if (r.status === "review") review++;
        if (r.status === "blocked") blocked++;
        if (r.status !== "accepted") continue;
        accepted++;
        const row = must(await ctx.db.from("signals").select("company_id").eq("workspace_id", ctx.workspaceId).eq("id", signal.id).single()) as { company_id: string };
        companies.add(row.company_id);
      }
    }
    // Só quem tem contato faltando, nunca verificado ou vencido; carteira protegida fica de fora.
    const enrich = await ctx.tool("companies.read", async () => {
      const out: string[] = [];
      for (const id of companies) {
        const contacts = await loadContacts(ctx.db, ctx.workspaceId, id);
        if ((unchecked(contacts) || needsEnrichment(contacts)) && !(await isProtected(ctx.db, ctx.workspaceId, id))) out.push(id);
      }
      return out;
    });
    const notes = [review ? `${review} empresa(s) parecida(s) para decidir em Sinais.` : "", blocked ? `${blocked} em carteira protegida.` : "", waiting].filter(Boolean);
    return {
      summary: `${accepted} sinal(is) aceito(s) no funil; ${enrich.length} empresa(s) para enriquecer.`,
      output: { accepted, companies: enrich }, needsHuman: notes.length ? notes.join(" ") : undefined,
    };
  },
};

const dispatch: AgentHandler = {
  agent: "director", kind: "director.dispatch", title: "Distribuir as próximas etapas",
  async run(ctx, input) {
    const cycle = String(input.cycle ?? "");
    if (!cycle) throw new Error("Etapa sem ciclo.");
    const { on, companies } = await ctx.tool("tasks.read", async () => {
      const found = must(await ctx.db.from("agent_tasks").select("output").eq("workspace_id", ctx.workspaceId)
        .eq("dedupe_key", `cycle:${cycle}:accept`).maybeSingle()) as { output: { companies?: string[] } | null } | null;
      return { on: await enabledAgents(ctx), companies: (found?.output?.companies ?? []).slice(0, MAX_ACCEPT) };
    });
    const createdBy = await creator(ctx, cycle);
    const skipped: string[] = [];
    const created: string[] = [];
    let previous = [ctx.taskId];

    if (companies.length && !on.has("enrichment")) skipped.push("Enriquecimento: agente desligado");
    else if (companies.length) {
      const ids: string[] = [];
      for (const companyId of companies) {
        ids.push(await node(ctx, cycle, { key: `enrich:${companyId}`, agent: "enrichment", kind: "enrichment.company",
          title: "Enriquecer empresa", priority: 60, input: { companyId, optional: true } }, previous));
      }
      previous = ids;
      created.push(...ids);
    }
    const add = async (step: Step) => {
      if (step.agent !== "director" && !on.has(step.agent)) { skipped.push(`${step.title}: agente desligado`); return; }
      previous = [await node(ctx, cycle, step, previous)];
      created.push(...previous);
    };
    await add({ key: "quality", agent: "quality", kind: "quality.check", title: "Conferir integridade", priority: 55 });
    await add({ key: "score", agent: "prospecting", kind: "prospecting.score", title: "Priorizar oportunidades", priority: 50 });
    await add({ key: "draft", agent: "prospecting", kind: "prospecting.draft", title: "Preparar abordagens", priority: 45 });
    await add({ key: "cadence", agent: "prospecting", kind: "prospecting.cadence", title: "Avançar cadências e montar a fila", priority: 40 });

    const sides: string[] = [];
    const side = async (step: Step) => {
      sides.push(await node(ctx, cycle, { ...step, input: { ...step.input, optional: true } }, [ctx.taskId]));
      created.push(sides.at(-1)!);
    };
    // Quem já procurou vem primeiro. Resposta automática ao cliente fica fora do ciclo: segue só a política própria.
    if (!on.has("attendance")) skipped.push("Qualificar leads novos: agente desligado");
    else for (const id of await ctx.tool("tasks.read", () => pendingLeads(ctx.db, ctx.workspaceId))) {
      await side({ key: `qualify:${id}`, dedupeKey: `qualify:${id}`, agent: "attendance", kind: "attendance.qualify",
        title: "Qualificar lead novo", priority: 75, input: { opportunityId: id } });
    }
    for (const step of SIDE) {
      if (on.has(step.agent)) await side(step);
      else skipped.push(`${step.title}: agente desligado`);
    }
    previous = [...previous, ...sides];
    await add({ key: "analyst", agent: "analyst", kind: "analyst.report", title: "Medir resultados e sugerir ajustes", priority: 35, input: { optional: true } });
    await add({ key: "close", agent: "director", kind: "director.close", title: "Consolidar o ciclo", priority: 30, createdBy });
    return { summary: `${created.length} etapa(s) distribuída(s).`, output: { skipped } };
  },
};

type Row = { id: string; agent: string; title: string; status: string; summary: string | null; output: { attention?: string; skipped?: string[] } | null };

const close: AgentHandler = {
  agent: "director", kind: "director.close", title: "Consolidar o ciclo",
  async run(ctx, input) {
    const cycle = String(input.cycle ?? "");
    const { nodes, tokens, cost } = await ctx.tool("tasks.read", async () => {
      const nodes = must(await ctx.db.from("agent_tasks").select("id,agent,title,status,summary,output").eq("workspace_id", ctx.workspaceId)
        .eq("parent_task_id", cycle).neq("id", ctx.taskId).order("created_at")) as Row[];
      const runs = must(await ctx.db.from("agent_runs").select("tokens,cost_micros").eq("workspace_id", ctx.workspaceId)
        .in("task_id", nodes.map((n) => n.id))) as { tokens: number; cost_micros: number | null }[];
      return { nodes, tokens: runs.reduce((t, r) => t + r.tokens, 0), cost: runs.reduce((t, r) => t + Number(r.cost_micros ?? 0), 0) };
    });
    const actions = nodes.flatMap((n) => n.output?.attention ? [{ taskId: n.id, step: n.title, action: n.output.attention }]
      : n.status === "failed" ? [{ taskId: n.id, step: n.title, action: "reprocessar ou conferir o erro" }] : []);
    const done = nodes.filter((n) => n.status === "done").length;
    return {
      summary: `Ciclo concluído: ${done} de ${nodes.length} etapa(s) sem falha, ${actions.length} ponto(s) para você.`,
      output: { done, total: nodes.length, tokens, costMicros: cost, actions },
      needsHuman: actions.length ? actions.map((a) => `${a.step}: ${a.action}`).join(" | ").slice(0, 1500) : undefined,
      blocking: true,
    };
  },
};

export const agents: AgentHandler[] = [plan, accept, dispatch, close];
