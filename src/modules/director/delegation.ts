/**
 * O que o diretor aciona para um item do plano: uma Skill publicada, preenchida só com dado registrado, ou um
 * processo ligado. Nada aqui envia nem altera registro comercial; o resultado é sugestão ou tarefa interna.
 * Processo só é iniciado "com aprovação" (depois de a pessoa aprovar o item) ou em automático limitado; com
 * autonomia desligada ou em sugestão, nunca.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { emergencyState } from "@/modules/maintenance/emergency";
import { listSkills, requestRun } from "@/modules/skills/service";

export type Delegable = { id: string; key: string; title: string; round: number; opportunity_id: string | null; reasons: { factor: string; reason: string }[] };
/** Teto de delegações sem aprovação por dia (AUTO LIMITADO). */
export const AUTO_PER_DAY = 5;

const must = <T>(r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};
const day = (d: string | Date) => new Date(d).toISOString().slice(0, 10);
type Plan = { skill?: { slug: string; input(): Promise<Record<string, unknown> | null> }; process?: string };

function planFor(db: SupabaseClient, ws: string, item: Delegable, live: Set<string>): Plan {
  const [kind, id] = item.key.split(":");
  const row = async <T>(table: string, columns: string) =>
    must(await db.from(table).select(columns).eq("workspace_id", ws).eq("id", id).maybeSingle()) as T | null;
  // O tipo do item vem antes da oportunidade: uma recompra também pode ter oportunidade.
  if (kind === "retention") return { process: "reativacao", skill: { slug: "recompra-reativacao", async input() {
    const r = await row<{ company_id: string | null; title: string; basis: string }>("retention_actions", "company_id,title,basis");
    const c = r?.company_id ? must(await db.from("companies").select("name").eq("workspace_id", ws).eq("id", r.company_id).maybeSingle()) as { name: string } | null : null;
    return r && c ? { cliente: c.name, ultimo_pedido: `${r.title}. ${r.basis}`.slice(0, 1500) } : null;
  } } };
  if (kind === "signal") return { skill: { slug: "qualificar-empresa", async input() {
    const s = await row<{ company_name: string; description: string; source_name: string }>("signals", "company_name,description,source_name");
    return s ? { empresa: s.company_name, informacoes: s.description, fonte: s.source_name } : null;
  } } };
  if (kind === "event") return { process: "marketing", skill: { slug: "calendario-marketing", async input() {
    const e = await row<{ name: string; starts_on: string | Date }>("calendar_events", "name,starts_on");
    return e ? { periodo: day(e.starts_on), datas: [e.name] } : null;
  } } };
  if (kind === "season") return { process: "campanha-sazonal", skill: { slug: "calendario-marketing", async input() {
    const s = await row<{ title: string; due_on: string | Date }>("seasonal_steps", "title,due_on");
    return s ? { periodo: day(s.due_on), datas: [s.title] } : null;
  } } };
  // O texto da reunião não é copiado para a fila: só o processo ligado trata.
  if (kind === "meeting") return { process: "reuniao" };
  if (!item.opportunity_id) return {};
  const proposal = item.reasons.find((r) => r.factor === "impacto");
  if (proposal && live.has("follow-up-proposta")) return { skill: { slug: "follow-up-proposta", async input() {
    const history = must(await db.from("activities").select("kind,body,occurred_at").eq("workspace_id", ws)
      .eq("opportunity_id", item.opportunity_id).order("occurred_at", { ascending: false }).limit(5)) as
      { kind: string; body: string | null; occurred_at: string }[];
    return history.length ? {
      proposta: `${item.title}. ${proposal.reason}`,
      historico: history.map((h) => `${day(h.occurred_at)} ${h.kind}: ${h.body ?? ""}`).join("\n").slice(0, 1500),
    } : null;
  } } };
  return { skill: { slug: "analisar-oportunidade", async input() {
    const s = must(await db.from("radar_settings").select("icp").eq("workspace_id", ws).maybeSingle()) as { icp: string | null } | null;
    return s?.icp ? {
      oportunidade: `${item.title}. ${item.reasons.filter((r) => r.factor !== "margem" && r.factor !== "probabilidade").map((r) => r.reason).join(". ")}`,
      perfil_ideal: s.icp,
    } : null;
  } } };
}

/** Skills publicadas, ligadas e não desligadas (OFF). */
async function liveSkills(db: SupabaseClient, ws: string) {
  return new Map((await listSkills(db, ws)).flatMap((s) =>
    (!s.suspended_at && s.live?.status === "published" && s.live.content?.autonomy !== "off" ? [[s.slug, s.live] as const] : [])));
}

/**
 * Processo que o diretor pode iniciar agora, ou null. Falha fechada: pausa de rotina ou de emergência total,
 * tabela de emergência ausente, autonomia fora do permitido ou execução já aberta não iniciam nada.
 * Sem aprovação (`auto`), também exige agentes ligados e nenhuma execução nas últimas 24 h.
 */
async function startable(db: SupabaseClient, ws: string, slug: string, auto: boolean) {
  const p = must(await db.from("processes").select("id,state").eq("workspace_id", ws).eq("slug", slug).maybeSingle()) as { id: string; state: string } | null;
  if (p?.state !== "active") return null;
  const settings = must(await db.from("radar_settings").select("automations_paused").eq("workspace_id", ws).maybeSingle()) as { automations_paused: boolean } | null;
  const stop = await emergencyState(db, ws);
  if (settings?.automations_paused || !stop.available || stop.channels.includes("all")) return null;
  // Import tardio: processes depende do registro de executores, que inclui o diretor.
  const service = await import("@/modules/processes/service");
  const { live } = await service.getProcess(db, ws, p.id);
  const autonomy = live?.content.autonomy;
  if (!live || !(autonomy === "auto_limited" || (!auto && autonomy === "approval"))) return null;
  const runs = (await service.listRuns(db, ws, p.id, 100)).filter((r) => !r.dry_run);
  if (runs.some((r) => r.open)) return null;
  if (auto) {
    if (runs.some((r) => Date.now() - new Date(r.created_at).getTime() < 86_400_000)) return null;
    // Como gatilho automático: etapa de agente desligado não roda.
    if (await service.activationProblem(db, ws, { ...live.content, trigger: { type: "event" } })) return null;
  }
  return (slot: string, userId: string | null) => service.startProcess(db, ws, p.id, { trigger: "manual", slot, userId });
}

/**
 * Depois de uma pessoa aprovar: Skill, senão processo ligado. Devolve a tarefa do runtime, ou null
 * (nada disponível, sem dado ou recusado): aí vale a tarefa para a equipe.
 */
export async function delegate(db: SupabaseClient, ws: string, item: Delegable, userId: string): Promise<string | null> {
  try {
    const live = await liveSkills(db, ws);
    const plan = planFor(db, ws, item, new Set(live.keys()));
    const version = plan.skill && live.get(plan.skill.slug);
    const input = version ? await plan.skill!.input() : null;
    if (version && input) return (await requestRun(db, ws, version.id, input, { userId, dryRun: false })).id;
    const start = plan.process ? await startable(db, ws, plan.process, false) : null;
    // A chave por item e rodada impede iniciar duas vezes pela mesma aprovação.
    if (!start) return null;
    const run = await start(`diretor:${item.key}:${item.round}`, userId);
    // Execução antiga (item devolvido e aprovado de novo): não há trabalho novo, vale a tarefa para a equipe.
    return run.created ? run.taskId : null;
  } catch (e) {
    console.error(JSON.stringify({ level: "error", directorDelegation: ws, message: e instanceof Error ? e.message : String(e) }));
    return null;
  }
}

/**
 * Sem aprovação repetida só para Skill ou processo em AUTO LIMITADO, item sem bloqueio e até o teto do dia.
 * A tarefa vai sem autor: agente desligado e teto diário continuam valendo.
 */
export async function autoDelegate(db: SupabaseClient, ws: string, on: string) {
  const live = await liveSkills(db, ws);
  const items = must(await db.from("director_items").select("id,key,title,round,opportunity_id,reasons,dependency,status,score")
    .eq("workspace_id", ws).eq("day", on).order("score", { ascending: false }).limit(200)) as
    (Delegable & { dependency: string | null; status: string })[];
  // O teto é contado pelas tarefas criadas no dia: a nota do item muda e viaja para o dia seguinte.
  let count = (must(await db.from("agent_tasks").select("id").eq("workspace_id", ws).like("dedupe_key", `director:${on}:%`).limit(AUTO_PER_DAY)) as unknown[]).length
    + (must(await db.from("process_runs").select("id").eq("workspace_id", ws).like("slot", `diretor:auto:${on}%`).limit(AUTO_PER_DAY)) as unknown[]).length;
  let started = 0;
  for (const item of items) {
    if (count >= AUTO_PER_DAY) break;
    if (item.status !== "suggested" || item.dependency) continue;
    try {
      const plan = planFor(db, ws, item, new Set(live.keys()));
      const version = plan.skill && live.get(plan.skill.slug);
      // Skill que pede aprovação fica para a pessoa: o processo não passa por cima dela.
      if (version && version.content.autonomy !== "auto_limited") continue;
      const input = version ? await plan.skill!.input() : null;
      const start = !input && plan.process ? await startable(db, ws, plan.process, true) : null;
      if (!input && !start) continue;
      // Só quem leva o item de "sugerido" adiante cria a tarefa.
      const won = must(await db.from("director_items").update({ status: "approved", note: AUTO_NOTE, decided_at: new Date().toISOString() })
        .eq("workspace_id", ws).eq("id", item.id).eq("status", "suggested").select("id")) as unknown[];
      if (!won.length) continue;
      try {
        let taskId: string;
        if (input) taskId = (await requestRun(db, ws, version!.id, input, { userId: null, dryRun: false, dedupeKey: `director:${on}:${item.key}` })).id;
        else {
          // Uma chave por processo e dia: dois itens do mesmo processo não o iniciam duas vezes.
          const run = await start!(`diretor:auto:${on}`, null);
          if (!run.created) throw new Error("Processo já iniciado hoje.");
          taskId = run.taskId;
        }
        must(await db.from("director_items").update({ skill_task_id: taskId }).eq("workspace_id", ws).eq("id", item.id));
      } catch (e) {
        must(await db.from("director_items").update({ status: "suggested", note: null }).eq("workspace_id", ws).eq("id", item.id));
        throw e;
      }
      count++;
      started++;
    } catch (e) {
      console.error(JSON.stringify({ level: "error", directorAuto: ws, message: e instanceof Error ? e.message : String(e) }));
    }
  }
  return started;
}
export const AUTO_NOTE = "Delegado pelo diretor (AUTO LIMITADO)";
