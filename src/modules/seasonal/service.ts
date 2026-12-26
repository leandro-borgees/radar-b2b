/**
 * Campanhas sazonais: um plano por edição do calendário. Gravação com o cliente do servidor.
 * Nada é enviado: a aprovação abre alertas de contato e prepara rascunhos (ver links.ts).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { date, today } from "@/lib/format";
import { channelBlock, contactBlock, type Channel, type Suppression } from "@/modules/cadence/eligibility";
import { isProtected } from "@/modules/crm/service";
import { inPriorityRegion } from "@/modules/intel/rules";
import { PROCESS_CATALOG } from "@/modules/processes/catalog";
import { cancelRun, confirmStep, startProcess } from "@/modules/processes/service";
import { agentDef } from "@/modules/agents/registry";
import { missingColumn } from "@/modules/meetings/confirmed";
import { fetchAll } from "@/modules/reports/fetch";
import { outcomeOf } from "@/modules/reports/outcome";
import { loadPurchases } from "@/modules/retention/service";
import { toSlug } from "@/modules/site/form";
import { computedDate } from "./dates";
import { missingTable } from "./due";
import { forgetLandingWithdrawal, withdrawLinked, type AdPauser, type Withdrawal } from "./links";
import { stepDue, windowsFor, type Windows } from "./rules";

export const UNAVAILABLE = "Aplique a migração 0037 para usar campanhas sazonais.";
export const PLAYBOOK = "campanha-sazonal";
export { missingTable };

const must = <T>(r: { data: T; error: { message: string; code?: string } | null }): T => {
  if (r.error) throw Object.assign(new Error(r.error.message), { code: r.error.code });
  return r.data;
};

export type Plan = {
  id: string; calendar_event_id: string | null; event_name: string; edition: number; target_date: string; windows: Windows;
  production_days: number | null; revision: number; status: "planned" | "approved" | "on_hold" | "cancelled"; status_reason: string | null;
  category_id: string | null; landing_slug: string | null; budget_cents: number | null; process_run_id: string | null; approved_at: string | null;
};
export type Step = { id: string; plan_id: string; key: string; title: string; position: number; due_on: string; done_at: string | null; owner_id?: string | null; owner_agent?: string | null };
const PLAN = "id,calendar_event_id,event_name,edition,target_date,windows,production_days,revision,status,status_reason,category_id,landing_slug,budget_cents,process_run_id,approved_at";
// "*": responsável (0061) vem quando existe.
const STEP = "*";

/** O banco de teste devolve data com hora; a comparação é sempre só pelo dia. */
const ymd = (v: string) => v.slice(0, 10);
const normalize = (p: Plan): Plan => ({ ...p, target_date: ymd(p.target_date) });

const getPlan = async (db: SupabaseClient, ws: string, id: string) => {
  const plan = must(await db.from("seasonal_plans").select(PLAN).eq("workspace_id", ws).eq("id", id).maybeSingle()) as Plan | null;
  if (!plan) throw new Error("Campanha não encontrada.");
  return normalize(plan);
};

export async function loadPlans(db: SupabaseClient, ws: string) {
  const plans = must(await db.from("seasonal_plans").select(PLAN).eq("workspace_id", ws).order("target_date").limit(200)) as Plan[];
  const steps = plans.length ? must(await db.from("seasonal_steps").select(STEP).eq("workspace_id", ws)
    .in("plan_id", plans.map((p) => p.id)).order("position")) as Step[] : [];
  return plans.map((p) => ({ ...normalize(p), steps: steps.filter((s) => s.plan_id === p.id).map((s) => ({ ...s, due_on: ymd(s.due_on) })) }));
}

/** Maior prazo (fornecedor + arte + personalização) entre os produtos ofertáveis; null = não cadastrado. */
export async function productionDays(db: SupabaseClient, ws: string, categoryId?: string | null) {
  let q = db.from("products").select("id").eq("workspace_id", ws).eq("published", true).eq("available", true);
  if (categoryId) q = q.eq("category_id", categoryId);
  const ids = new Set((must(await q.limit(1000)) as { id: string }[]).map((p) => p.id));
  const rows = must(await db.from("product_commercials").select("product_id,supplier_lead_days,art_days,personalization_days")
    .eq("workspace_id", ws).limit(1000)) as { product_id: string; supplier_lead_days: number | null; art_days: number | null; personalization_days: number | null }[];
  const totals = rows.filter((r) => ids.has(r.product_id))
    .map((r) => [r.supplier_lead_days, r.art_days, r.personalization_days])
    .filter((d) => d.some((x) => x !== null)).map((d) => d.reduce<number>((t, x) => t + Number(x ?? 0), 0));
  return totals.length ? Math.max(...totals) : null;
}

/** Títulos do roteiro: a versão publicada do processo manda; sem ela, o inventário. */
async function playbook(db: SupabaseClient, ws: string) {
  const fallback = PROCESS_CATALOG.find((p) => p.slug === PLAYBOOK)!.spec.steps;
  const process = must(await db.from("processes").select("id,state").eq("workspace_id", ws).eq("slug", PLAYBOOK).maybeSingle()) as
    { id: string; state: string } | null;
  if (!process) return { steps: fallback, processId: null };
  const live = must(await db.from("process_versions").select("content").eq("workspace_id", ws).eq("process_id", process.id)
    .eq("status", "published").maybeSingle()) as { content: { steps: { key: string; title: string }[] } } | null;
  // Processo desligado ou pausado não é ligado em silêncio: o plano anda só pelas próprias datas.
  return { steps: live?.content.steps ?? fallback, processId: process.state === "active" && live ? process.id : null };
}

/** Abre os passos (uma vez por chave) e a execução do processo da revisão atual. */
async function openPlan(db: SupabaseClient, ws: string, plan: Plan, userId: string | null) {
  const { steps, processId } = await playbook(db, ws);
  const rows = steps.map((s, i) => ({
    workspace_id: ws, plan_id: plan.id, key: s.key, title: s.title, position: i, due_on: stepDue(s.key, plan.target_date, plan.windows),
  }));
  const add = (values: object[]) => db.from("seasonal_steps").upsert(values, { onConflict: "workspace_id,plan_id,key", ignoreDuplicates: true });
  // Quem planejou responde por cada passo até alguém trocar; repetir não muda o responsável.
  let added = await add(userId ? rows.map((r) => ({ ...r, owner_id: userId })) : rows);
  if (added.error && missingColumn(added.error)) added = await add(rows);
  must(added);
  if (!processId) return;
  try {
    const run = await startProcess(db, ws, processId, { trigger: "event", slot: `season:${plan.id}:r${plan.revision}`, userId });
    must(await db.from("seasonal_plans").update({ process_run_id: run.runId }).eq("workspace_id", ws).eq("id", plan.id));
  } catch (e) {
    // Limite de execuções abertas ou versão inválida: o plano continua valendo.
    console.error("processo sazonal", plan.id, e instanceof Error ? e.message : e);
  }
}

/** Erro ao cancelar sobe e o ponteiro fica: a próxima passada tenta de novo. */
async function stopRun(db: SupabaseClient, ws: string, plan: Plan) {
  if (!plan.process_run_id) return;
  const run = must(await db.from("process_runs").select("task_id").eq("workspace_id", ws).eq("id", plan.process_run_id).maybeSingle()) as
    { task_id: string | null } | null;
  if (run?.task_id) await cancelRun(db, ws, plan.process_run_id);
  must(await db.from("seasonal_plans").update({ process_run_id: null }).eq("workspace_id", ws).eq("id", plan.id));
}

/** Nada obsoleto fica pendente: alertas, publicações agendadas, cadências, página e anúncio ligados. */
async function withdraw(db: SupabaseClient, ws: string, plan: Plan, reason: string, mode: "cancel" | "replan", ads?: AdPauser) {
  // Antes de descartar os alertas: é por eles que se sabe quais cadências nasceram da campanha.
  const report = await withdrawLinked(db, ws, plan, reason, mode, ads);
  must(await db.from("retention_actions").update({ status: "dismissed", outcome: reason })
    .eq("workspace_id", ws).like("dedupe_key", `season:${plan.id}:%`).in("status", ["open", "blocked"]));
  await stopRun(db, ws, plan);
  return report;
}

/** O roteiro e o processo mostram a mesma coisa: passo feito confirma a tarefa, tarefa feita marca o passo. */
export async function mirrorRun(db: SupabaseClient, ws: string, planId: string) {
  const plan = await getPlan(db, ws, planId);
  if (!plan.process_run_id) return;
  const run = must(await db.from("process_runs").select("task_id").eq("workspace_id", ws).eq("id", plan.process_run_id).maybeSingle()) as
    { task_id: string | null } | null;
  if (!run?.task_id) return;
  const tasks = must(await db.from("agent_tasks").select("id,status,input").eq("workspace_id", ws).eq("parent_task_id", run.task_id)) as
    { id: string; status: string; input: { step?: string } }[];
  const steps = must(await db.from("seasonal_steps").select("id,key,done_at,done_by").eq("workspace_id", ws).eq("plan_id", planId)) as
    { id: string; key: string; done_at: string | null; done_by: string | null }[];
  for (const s of steps) {
    const task = tasks.find((t) => t.input.step === s.key);
    if (!task) continue;
    if (s.done_at && s.done_by && task.status === "waiting_human") await confirmStep(db, ws, task.id, s.done_by);
    // Passo reaberto por alguém (autor sem data) não volta a ser marcado sozinho.
    else if (!s.done_at && !s.done_by && task.status === "done") {
      must(await db.from("seasonal_steps").update({ done_at: new Date().toISOString() }).eq("workspace_id", ws).eq("id", s.id));
    }
  }
}

/** Situação do processo do roteiro, para a tela avisar quando não há execução. */
export async function playbookState(db: SupabaseClient, ws: string) {
  const p = must(await db.from("processes").select("state").eq("workspace_id", ws).eq("slug", PLAYBOOK).maybeSingle()) as { state: string } | null;
  return p?.state ?? "missing";
}

export async function createPlan(db: SupabaseClient, ws: string, eventId: string,
  o: { userId: string | null; categoryId?: string | null; budgetCents?: number | null; timezone: string; now?: Date }) {
  const event = must(await db.from("calendar_events").select("id,name,year,starts_on,active,lead_days").eq("workspace_id", ws).eq("id", eventId).maybeSingle()) as
    { id: string; name: string; year: number; starts_on: string | null; active: boolean; lead_days: number } | null;
  if (!event?.active) throw new Error("Data do calendário não encontrada ou inativa.");
  if (!event.starts_on) throw new Error("Informe o dia no calendário antes de planejar: a data não é inventada.");
  event.starts_on = ymd(event.starts_on);
  if (event.starts_on < today(o.timezone, o.now)) throw new Error("Essa data já passou.");
  const production = await productionDays(db, ws, o.categoryId);
  const old = must(await db.from("seasonal_plans").select(PLAN).eq("workspace_id", ws).eq("calendar_event_id", eventId).maybeSingle()) as Plan | null;
  if (old && old.status !== "cancelled") {
    await openPlan(db, ws, old, o.userId); // completa o que uma falha anterior deixou pela metade
    return { id: old.id, created: false };
  }
  const values = {
    event_name: event.name, edition: event.year, target_date: event.starts_on, windows: windowsFor(production, event.lead_days),
    production_days: production, category_id: o.categoryId ?? null, budget_cents: o.budgetCents ?? null, created_by: o.userId,
    status: "planned", status_reason: null, approved_by: null, approved_at: null,
  };
  let id = old?.id;
  if (old) {
    must(await db.from("seasonal_plans").update({ ...values, revision: old.revision + 1 }).eq("workspace_id", ws).eq("id", old.id));
    must(await db.from("seasonal_steps").delete().eq("workspace_id", ws).eq("plan_id", old.id));
    await forgetLandingWithdrawal(db, ws, old.id);
  } else {
    const inserted = await db.from("seasonal_plans").insert({ workspace_id: ws, calendar_event_id: eventId, ...values }).select("id").single();
    if (inserted.error?.code === "23505") return createPlan(db, ws, eventId, o);
    id = (must(inserted) as { id: string }).id;
  }
  await openPlan(db, ws, await getPlan(db, ws, id!), o.userId);
  return { id: id!, created: true };
}

/** `ads` só vem de uma ação do proprietário; sem ele, anúncio no ar fica como "pausa pendente". */
export async function cancelPlan(db: SupabaseClient, ws: string, planId: string, reason: string, ads?: AdPauser): Promise<Withdrawal> {
  const plan = await getPlan(db, ws, planId);
  const report = await withdraw(db, ws, plan, reason, "cancel", ads);
  must(await db.from("seasonal_plans").update({ status: "cancelled", status_reason: reason, approved_at: null, approved_by: null })
    .eq("workspace_id", ws).eq("id", planId));
  return report;
}

/** Chamar antes de excluir uma data do calendário. */
export async function cancelEventPlans(db: SupabaseClient, ws: string, eventId: string) {
  const r = await db.from("seasonal_plans").select("id").eq("workspace_id", ws).eq("calendar_event_id", eventId).neq("status", "cancelled");
  if (r.error && missingTable(r.error)) return 0;
  let unpaused = 0;
  for (const p of must(r) as { id: string }[]) {
    const report = await cancelPlan(db, ws, p.id, "Data excluída do calendário");
    unpaused += report.ads.filter((a) => a.state !== "paused").length;
  }
  return unpaused;
}

/** Leva adiamentos e cancelamentos do calendário aos planos. Repetir não muda nada. */
export async function syncPlans(db: SupabaseClient, ws: string) {
  const r = await db.from("seasonal_plans").select(PLAN).eq("workspace_id", ws).neq("status", "cancelled").limit(500);
  if (r.error && missingTable(r.error)) return 0;
  const plans = (must(r) as Plan[]).map(normalize);
  let changed = 0;
  for (const plan of plans) {
    await mirrorRun(db, ws, plan.id).catch((e) => console.error("espelho do processo", plan.id, e instanceof Error ? e.message : e));
    const event = plan.calendar_event_id ? must(await db.from("calendar_events").select("name,starts_on,active,lead_days")
      .eq("workspace_id", ws).eq("id", plan.calendar_event_id).maybeSingle()) as { name: string; starts_on: string | null; active: boolean; lead_days: number } | null : null;
    if (event?.starts_on) event.starts_on = ymd(event.starts_on);
    if (!event?.active) {
      await cancelPlan(db, ws, plan.id, "Data cancelada ou desativada no calendário");
      changed++;
    } else if (!event.starts_on) {
      if (plan.status === "on_hold") continue;
      await withdraw(db, ws, plan, "Data adiada sem novo dia", "replan");
      must(await db.from("seasonal_plans").update({
        status: "on_hold", status_reason: "Data adiada sem novo dia", approved_at: null, approved_by: null,
      }).eq("workspace_id", ws).eq("id", plan.id));
      changed++;
    } else if (event.starts_on !== plan.target_date || plan.status === "on_hold") {
      const reason = `Data mudou de ${date(plan.target_date)} para ${date(event.starts_on)}: revise e aprove de novo`;
      await withdraw(db, ws, plan, reason, "replan");
      must(await db.from("seasonal_plans").update({
        target_date: event.starts_on, edition: Number(event.starts_on.slice(0, 4)), revision: plan.revision + 1,
        windows: windowsFor(plan.production_days, event.lead_days),
        status: "planned", status_reason: reason, approved_at: null, approved_by: null,
      }).eq("workspace_id", ws).eq("id", plan.id));
      // Demanda e preparo continuam feitos; a aprovação caiu, então ela e o que depende dela reabrem.
      const approval = must(await db.from("seasonal_steps").select("position").eq("workspace_id", ws).eq("plan_id", plan.id)
        .eq("key", "aprovar").maybeSingle()) as { position: number } | null;
      if (approval) must(await db.from("seasonal_steps").update({ done_at: null, done_by: null })
        .eq("workspace_id", ws).eq("plan_id", plan.id).gte("position", approval.position));
      // Todos ganham o prazo da nova data.
      for (const s of must(await db.from("seasonal_steps").select("id,key").eq("workspace_id", ws).eq("plan_id", plan.id)) as { id: string; key: string }[]) {
        must(await db.from("seasonal_steps").update({ due_on: stepDue(s.key, event.starts_on, windowsFor(plan.production_days, event.lead_days)) }).eq("workspace_id", ws).eq("id", s.id));
      }
      await openPlan(db, ws, await getPlan(db, ws, plan.id), null);
      changed++;
    } else if (await reschedule(db, ws, plan, event.lead_days)) changed++;
  }
  return changed;
}

/**
 * Antecedência mudada no calendário: passos abertos e alertas pendentes ganham novo prazo. A data é a mesma,
 * então a aprovação continua valendo e nada é retirado.
 */
async function reschedule(db: SupabaseClient, ws: string, plan: Plan, leadDays: number) {
  const windows = windowsFor(plan.production_days, leadDays);
  if ((Object.keys(windows) as (keyof Windows)[]).every((k) => windows[k] === plan.windows[k])) return false;
  if (plan.target_date < new Date().toISOString().slice(0, 10)) return false;
  for (const s of must(await db.from("seasonal_steps").select("id,key").eq("workspace_id", ws).eq("plan_id", plan.id).is("done_at", null)) as
    { id: string; key: string }[]) {
    must(await db.from("seasonal_steps").update({ due_on: stepDue(s.key, plan.target_date, windows) }).eq("workspace_id", ws).eq("id", s.id));
  }
  // Como na aprovação: alerta nunca nasce vencido.
  const due = [stepDue("campanha", plan.target_date, windows), new Date().toISOString().slice(0, 10)].sort()[1];
  must(await db.from("retention_actions").update({ due_on: due })
    .eq("workspace_id", ws).like("dedupe_key", `season:${plan.id}:%`).in("status", ["open", "blocked"]));
  // Por último: se algo falhar antes, a próxima passada refaz.
  must(await db.from("seasonal_plans").update({ windows }).eq("workspace_id", ws).eq("id", plan.id));
  return true;
}

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

/**
 * Sugestões só com base real, calculadas na leitura e nunca gravadas: orçamento informado na edição anterior
 * e kits ativos da mesma ocasião com todos os itens publicados e disponíveis. null/vazio = "não informado".
 */
export async function suggestions(db: SupabaseClient, ws: string, plan: Pick<Plan, "event_name" | "edition" | "category_id">) {
  const previous = must(await db.from("seasonal_plans").select("budget_cents").eq("workspace_id", ws)
    .eq("event_name", plan.event_name).eq("edition", plan.edition - 1).neq("status", "cancelled").limit(1)) as { budget_cents: number | null }[];
  const cents = previous[0]?.budget_cents;
  const budget = cents == null ? null : { cents: Number(cents), basis: `orçamento informado na edição ${plan.edition - 1}` };
  const active = must(await db.from("kits").select("name,occasion,tier,items").eq("workspace_id", ws).eq("active", true).order("name").limit(100)) as
    { name: string; occasion: string; tier: string; items: { product_id: string }[] }[];
  const offered = new Map((must(await db.from("products").select("id,category_id").eq("workspace_id", ws)
    .eq("published", true).eq("available", true).limit(1000)) as { id: string; category_id: string | null }[]).map((p) => [p.id, p.category_id]));
  const event = ` ${plain(plan.event_name)} `;
  const kits = active.filter((k) => {
    const occasion = plain(k.occasion);
    return occasion.length >= 4 && event.includes(` ${occasion} `) && k.items.length > 0 && k.items.every((i) => offered.has(i.product_id))
      && (!plan.category_id || k.items.some((i) => offered.get(i.product_id) === plan.category_id));
  }).map((k) => ({ name: k.name, tier: k.tier, occasion: k.occasion }));
  return { budget, kits };
}

export async function setStepDone(db: SupabaseClient, ws: string, stepId: string, userId: string, done: boolean) {
  const row = must(await db.from("seasonal_steps").update({ done_at: done ? new Date().toISOString() : null, done_by: userId })
    .eq("workspace_id", ws).eq("id", stepId).select("plan_id").single()) as { plan_id: string };
  await mirrorRun(db, ws, row.plan_id);
}

/** Responsável de um passo: pessoa ativa da operação, um agente ou ninguém. */
export async function assignStep(db: SupabaseClient, ws: string, stepId: string, owner: string | null) {
  const agent = owner?.startsWith("agent:") ? owner.slice(6) : null;
  const person = owner && !agent ? owner : null;
  if (agent && !agentDef(agent)) throw new Error("Agente desconhecido.");
  if (person && !(must(await db.from("memberships").select("user_id").eq("workspace_id", ws).eq("user_id", person)
    .is("revoked_at", null)) as unknown[]).length) throw new Error("Responsável não faz parte da operação.");
  const r = await db.from("seasonal_steps").update({ owner_id: person, owner_agent: agent }).eq("workspace_id", ws).eq("id", stepId).select("id");
  if (r.error && missingColumn(r.error)) throw new Error("Aplique a migração 0061 para definir o responsável.");
  if (!(must(r) as unknown[]).length) throw new Error("Passo não encontrado.");
}

export type Member = { companyId: string; company: string; basis: string; channels: Channel[]; contact: string | null };
const CHANNELS: Channel[] = ["email", "whatsapp", "call"];
const SEASON_DAYS = 45;

/** Distância em dias dentro do ano, ignorando o ano. */
const dayGap = (a: string, b: string) => {
  const d = Math.abs(Date.parse(`2000-${a.slice(5)}T12:00:00Z`) - Date.parse(`2000-${b.slice(5)}T12:00:00Z`)) / 86_400_000;
  return Math.min(d, 366 - d);
};

type Signal = { company_id: string | null; kind: string; city: string | null; zone: string | null; region: string | null; description: string };
type Profile = { segments: string[] | null; regions: string[] | null; priority_zones: string[] | null; icp_confirmed_at: string | null };
const PROSPECT_LIMIT = 200;
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

/** Quem nunca comprou, mas tem sinal aceito ou novo, ou se encaixa no perfil ideal confirmado. */
async function prospects(db: SupabaseClient, ws: string, buyers: Set<string>) {
  const out = new Map<string, string>();
  const signals = await fetchAll<Signal>((a, b) => db.from("signals").select("company_id,kind,city,zone,region,description")
    .eq("workspace_id", ws).in("status", ["new", "accepted"]).order("id").range(a, b));
  for (const s of signals) {
    if (s.company_id && !buyers.has(s.company_id)) out.set(s.company_id, `Sinal: ${s.description.slice(0, 160)}`);
  }
  const icp = must(await db.from("radar_settings").select("segments,regions,priority_zones,icp_confirmed_at")
    .eq("workspace_id", ws).maybeSingle()) as Profile | null;
  if (!icp?.icp_confirmed_at) return out;
  const segments = (icp.segments ?? []).map(fold).filter(Boolean);
  const companies = await fetchAll<{ id: string; segment: string | null; city: string | null; zone: string | null }>((a, b) =>
    db.from("companies").select("id,segment,city,zone").eq("workspace_id", ws).order("id").range(a, b));
  for (const c of companies) {
    if (buyers.has(c.id) || out.has(c.id)) continue;
    const reasons: string[] = [];
    if (c.segment && segments.some((g) => fold(c.segment!).includes(g))) reasons.push(`segmento ${c.segment}`);
    if (inPriorityRegion({ city: c.city, zone: c.zone, region: null }, icp)) reasons.push("região prioritária");
    if (reasons.length) out.set(c.id, `Perfil ideal: ${reasons.join(", ")}`);
  }
  return out;
}

/** Um por empresa, sem quem pediu para não ser contatado nem quem já está em outra frente. */
export async function audience(db: SupabaseClient, ws: string, planId: string, timezone: string, o: { prospects?: boolean } = {}) {
  const plan = await getPlan(db, ws, planId);
  const { purchases } = await loadPurchases(db, ws, timezone);
  const history = new Map<string, { on: string; item: string; seasonal: boolean }>();
  for (const p of [...purchases].sort((a, b) => a.on.localeCompare(b.on))) {
    if (!p.companyId) continue;
    const seasonal = dayGap(p.on, plan.target_date) <= SEASON_DAYS;
    if (!history.get(p.companyId)?.seasonal || seasonal) history.set(p.companyId, { on: p.on, item: p.item, seasonal });
  }
  const all = <T>(table: string, cols: string) =>
    fetchAll<T>((a, b) => db.from(table).select(cols).eq("workspace_id", ws).order("id").range(a, b));
  const companies = new Map((await all<{ id: string; name: string }>("companies", "id,name")).map((c) => [c.id, c.name]));
  const contacts = await all<{ id: string; company_id: string | null; name: string; email: string | null; phone: string | null; whatsapp_permission: string }>(
    "contacts", "id,company_id,name,email,phone,whatsapp_permission");
  const suppressions = await all<Suppression>("suppressions", "channel,value");
  const enrolled = new Set((await all<{ contact_id: string | null; status: string }>("cadence_enrollments", "contact_id,status"))
    .filter((e) => e.status === "active" || e.status === "paused").map((e) => e.contact_id));
  const actions = await all<{ company_id: string | null; kind: string; status: string; dedupe_key: string }>(
    "retention_actions", "company_id,kind,status,dedupe_key");
  const mine = `season:${plan.id}:`;
  const busy = new Set(actions.filter((a) => a.status === "open" && ["repurchase", "occasion", "recovery"].includes(a.kind)
    && !a.dedupe_key.startsWith(mine)).map((a) => a.company_id));

  const eligible: Member[] = [], excluded: { companyId: string; company: string; reason: string }[] = [];
  const candidates: [string, string, boolean][] = [...history].map(([id, h]) =>
    [id, `${h.seasonal ? "Comprou nesta época" : "Já comprou"}: ${h.item} em ${date(h.on)}`, false]);
  let inFunnel = new Set<string | null>();
  if (o.prospects) {
    const found = await prospects(db, ws, new Set(history.keys()));
    candidates.push(...[...found].slice(0, PROSPECT_LIMIT).map(([id, basis]): [string, string, boolean] => [id, basis, true]));
    const openStages = new Set((await all<{ id: string; kind: string }>("funnel_stages", "id,kind"))
      .filter((x) => x.kind === "open").map((x) => x.id));
    inFunnel = new Set((await all<{ company_id: string | null; stage_id: string }>("opportunities", "id,company_id,stage_id"))
      .filter((x) => openStages.has(x.stage_id)).map((x) => x.company_id));
  }
  for (const [companyId, basis, prospect] of candidates) {
    const company = companies.get(companyId);
    if (!company) continue;
    const out = (reason: string) => excluded.push({ companyId, company, reason });
    const people = contacts.filter((c) => c.company_id === companyId);
    const open = people.filter((c) => !contactBlock(c, suppressions));
    if (people.length && !open.length) { out("Descadastro ou supressão"); continue; }
    if (people.some((c) => enrolled.has(c.id))) { out("Já está em uma cadência"); continue; }
    if (busy.has(companyId)) { out("Já tem alerta de recompra aberto"); continue; }
    if (prospect && inFunnel.has(companyId)) { out("Já tem oportunidade aberta"); continue; }
    const purpose = prospect ? "prospecting" : "repurchase";
    const best = open.map((c) => ({ c, channels: CHANNELS.filter((ch) => !channelBlock(ch, c, suppressions, purpose)) }))
      .sort((a, b) => b.channels.length - a.channels.length)[0];
    if (!best?.channels.length) { out("Sem canal elegível cadastrado"); continue; }
    if (await isProtected(db, ws, companyId)) { out("Carteira protegida"); continue; }
    eligible.push({ companyId, company, contact: best.c.name, channels: best.channels, basis });
  }
  return { eligible: eligible.sort((a, b) => a.company.localeCompare(b.company)), excluded };
}

/** Aprova a revisão atual e abre um alerta de contato por empresa elegível (nenhum envio). */
export async function approvePlan(db: SupabaseClient, ws: string, planId: string, userId: string, timezone: string, now = new Date(),
  o: { prospects?: boolean } = {}) {
  const plan = await getPlan(db, ws, planId);
  if (plan.status !== "planned" && plan.status !== "approved") throw new Error("Essa campanha não está disponível para aprovação.");
  const event = plan.calendar_event_id ? must(await db.from("calendar_events").select("starts_on,active")
    .eq("workspace_id", ws).eq("id", plan.calendar_event_id).maybeSingle()) as { starts_on: string | null; active: boolean } | null : null;
  if (!event?.active || !event.starts_on || ymd(event.starts_on) !== plan.target_date) throw new Error("A data mudou no calendário. Atualize a página e revise.");
  if (plan.target_date < today(timezone, now)) throw new Error("Essa data já passou.");
  const { eligible } = await audience(db, ws, planId, timezone, o);
  const due = [stepDue("campanha", plan.target_date, plan.windows), today(timezone, now)].sort()[1];
  const had = new Set((must(await db.from("retention_actions").select("company_id").eq("workspace_id", ws)
    .like("dedupe_key", `season:${plan.id}:%`).neq("status", "dismissed")) as { company_id: string }[]).map((r) => r.company_id));
  const rows = eligible.filter((m) => !had.has(m.companyId)).map((m) => ({
    workspace_id: ws, company_id: m.companyId, kind: "occasion", due_on: due,
    title: `${plan.event_name} ${plan.edition}: falar com ${m.company}`.slice(0, 200), basis: m.basis,
    dedupe_key: `season:${plan.id}:r${plan.revision}:${m.companyId}`,
  }));
  if (rows.length) must(await db.from("retention_actions").upsert(rows, { onConflict: "workspace_id,dedupe_key", ignoreDuplicates: true }));
  must(await db.from("seasonal_plans").update({ status: "approved", status_reason: null, approved_by: userId, approved_at: now.toISOString() })
    .eq("workspace_id", ws).eq("id", planId));
  must(await db.from("seasonal_steps").update({ done_at: now.toISOString(), done_by: userId })
    .eq("workspace_id", ws).eq("plan_id", planId).eq("key", "aprovar"));
  await mirrorRun(db, ws, planId);
  return rows.length;
}

/** Página de captura em rascunho no site existente; publicar continua sendo decisão em /site. */
export async function createLandingDraft(db: SupabaseClient, ws: string, planId: string) {
  const plan = await getPlan(db, ws, planId);
  if (plan.status === "cancelled") throw new Error("Campanha cancelada.");
  const page = {
    workspace_id: ws, title: `${plan.event_name} ${plan.edition}: brindes personalizados`,
    body: "Conte a quantidade, o prazo e o objetivo da ação. Retornamos com as opções disponíveis.",
    category_id: plan.category_id, published: false,
  };
  let slug = plan.landing_slug;
  if (slug) {
    must(await db.from("landing_pages").upsert({ ...page, slug }, { onConflict: "workspace_id,slug", ignoreDuplicates: true }));
  } else {
    // Página que já existe nunca é adotada: cancelar a campanha a tiraria do ar.
    const base = toSlug(`${plan.event_name} ${plan.edition}`);
    for (let n = 1; !slug; n++) {
      const candidate = n === 1 ? base : `${base.slice(0, 76)}-${n}`;
      const r = await db.from("landing_pages").insert({ ...page, slug: candidate });
      if (!r.error) slug = candidate;
      else if (r.error.code !== "23505" || n >= 20) throw new Error(r.error.message);
    }
  }
  must(await db.from("seasonal_plans").update({ landing_slug: slug }).eq("workspace_id", ws).eq("id", planId));
  return slug;
}

/** O que a edição gerou: alertas e pedidos vindos da página da campanha. */
export async function planResult(db: SupabaseClient, ws: string, plan: Pick<Plan, "id" | "landing_slug">) {
  const actions = must(await db.from("retention_actions").select("status,revenue_cents").eq("workspace_id", ws)
    .like("dedupe_key", `season:${plan.id}:%`)) as { status: string; revenue_cents: number | null }[];
  // submitQuote grava "Página: <slug>" como última linha da descrição do pedido.
  const requests = plan.landing_slug ? await fetchAll<{ id: string; opportunity_id: string | null; description: string | null }>((a, b) =>
    db.from("quote_requests").select("id,opportunity_id,description").eq("workspace_id", ws)
      .like("description", `%Página: ${plan.landing_slug}`).order("id").range(a, b)) : [];
  return {
    alerts: actions.filter((a) => a.status !== "dismissed").length, done: actions.filter((a) => a.status === "done").length,
    // Informado nos alertas; pode se sobrepor à receita da página, por isso não se soma.
    alertRevenueCents: actions.reduce((t, a) => t + Number(a.revenue_cents ?? 0), 0),
    landing: await outcomeOf(db, ws, requests.flatMap((r) => (r.opportunity_id ? [r.opportunity_id] : []))),
  };
}

/** Preenche o dia das datas que têm regra e ainda não têm dia; não mexe no que alguém informou. */
export async function fillComputedDates(db: SupabaseClient, ws: string, year: number) {
  const rows = must(await db.from("calendar_events").select("id,name,starts_on").eq("workspace_id", ws).eq("year", year).limit(500)) as
    { id: string; name: string; starts_on: string | null }[];
  let changed = 0;
  for (const row of rows) {
    const rule = row.starts_on ? null : computedDate(row.name, year);
    if (!rule) continue;
    must(await db.from("calendar_events").update({
      starts_on: rule.starts_on, ends_on: rule.ends_on, month: Number(rule.starts_on.slice(5, 7)),
      date_status: "confirmed", verified_at: new Date().toISOString(), source_name: `Regra de cálculo: ${rule.basis}`, source_url: null,
    }).eq("workspace_id", ws).eq("id", row.id));
    changed++;
  }
  return changed;
}
