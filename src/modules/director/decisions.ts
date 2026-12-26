/** Central do operador sobre o plano. `db` é service_role: quem chama confere o papel e a operação. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { cancelTask, retryTask } from "@/modules/agents/runtime";
import { today } from "@/lib/format";
import { zonedToIso } from "@/modules/crm/util";
import { isOrder } from "@/modules/reports/metrics";
import { loadOpportunities, loadSales, missingTable } from "@/modules/reports/sales";
import { recalculate } from "@/modules/scoring/service";
import { REPLANNED } from "./briefing";
import { listSkills, requestRun } from "@/modules/skills/service";
import { COMMERCIAL } from "@/lib/roles";

/** Depois destas falhas o item não volta a acionar agente ou Skill: vira tarefa de pessoa. */
export const MAX_ROUNDS = 2;
export type Action = "approve" | "return" | "reject" | "take_over" | "delegate" | "pause" | "resume";
export const STATUS_LABEL: Record<string, string> = {
  suggested: "Sugerida", approved: "Aprovada", returned: "Devolvida", rejected: "Rejeitada", taken_over: "Assumida", paused: "Pausada",
};
const RULES: Record<Action, { from: string[]; to: string }> = {
  approve: { from: ["suggested", "returned"], to: "approved" },
  return: { from: ["suggested", "approved", "taken_over"], to: "returned" },
  reject: { from: ["suggested", "approved", "returned", "paused"], to: "rejected" },
  take_over: { from: ["suggested", "approved", "returned"], to: "taken_over" },
  // Delegar é assumir em nome de outra pessoa: a tarefa fica com ela.
  delegate: { from: ["suggested", "approved", "returned", "taken_over"], to: "taken_over" },
  pause: { from: ["suggested", "approved", "returned"], to: "paused" },
  resume: { from: ["paused"], to: "suggested" },
};
/** Aviso sobre outra tela (aprovação, anúncio, conexão): aprovar aqui não resolveria o original. */
export const canApprove = (key: string) => !/^(approval|ad|connection|feedback|quality|signal|source|event):/.test(key);
/** Feedback já tem tarefa e responsável na própria página: aqui sairia outra em dobro. */
export const canAssign = (key: string) => !key.startsWith("feedback:");

type Row = { id: string; key: string; title: string; next_action: string; status: string; round: number; opportunity_id: string | null;
  agent_task_id: string | null; crm_task_id: string | null; skill_task_id: string | null; reasons: { factor: string; reason: string }[] };

const must = <T>(r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};

/**
 * Skill publicada que serve à oportunidade, preenchida só com dado registrado. Devolve a tarefa do runtime, ou null
 * (sem Skill publicada, sem dado ou entrada recusada): aí vale a tarefa para a equipe.
 */
async function runSkill(db: SupabaseClient, ws: string, item: Row, userId: string) {
  if (!item.opportunity_id) return null;
  try {
    const live = new Map((await listSkills(db, ws)).flatMap((s) => (!s.suspended_at && s.live?.status === "published" ? [[s.slug, s.live] as const] : [])));
    const proposal = item.reasons.find((r) => r.factor === "impacto");
    if (proposal && live.has("follow-up-proposta")) {
      const history = must(await db.from("activities").select("kind,body,occurred_at").eq("workspace_id", ws)
        .eq("opportunity_id", item.opportunity_id).order("occurred_at", { ascending: false }).limit(5)) as
        { kind: string; body: string | null; occurred_at: string }[];
      if (history.length) {
        return (await requestRun(db, ws, live.get("follow-up-proposta")!.id, {
          proposta: `${item.title}. ${proposal.reason}`,
          historico: history.map((h) => `${new Date(h.occurred_at).toISOString().slice(0, 10)} ${h.kind}: ${h.body ?? ""}`).join("\n").slice(0, 1500),
        }, { userId, dryRun: false })).id;
      }
    }
    if (live.has("analisar-oportunidade")) {
      const settings = must(await db.from("radar_settings").select("icp").eq("workspace_id", ws).maybeSingle()) as { icp: string | null } | null;
      if (settings?.icp) {
        return (await requestRun(db, ws, live.get("analisar-oportunidade")!.id,
          { oportunidade: `${item.title}. ${item.reasons.filter((r) => r.factor !== "margem" && r.factor !== "probabilidade").map((r) => r.reason).join(". ")}`, perfil_ideal: settings.icp }, { userId, dryRun: false })).id;
      }
    }
  } catch (e) {
    console.error(JSON.stringify({ level: "error", directorSkill: ws, message: e instanceof Error ? e.message : String(e) }));
  }
  return null;
}

/** false = o item mudou de situação, é de outra operação ou a ação não vale. A troca condicional evita efeito em dobro. */
export async function decideItem(db: SupabaseClient, ws: string, id: string, action: Action, userId: string, note: string, assignee?: string) {
  const rule = RULES[action];
  const reason = note.trim().slice(0, 500);
  if ((action === "return" || action === "reject") && !reason) return false;
  const item = must(await db.from("director_items")
    .select("id,key,title,next_action,status,round,opportunity_id,agent_task_id,crm_task_id,skill_task_id,reasons")
    .eq("workspace_id", ws).eq("id", id).maybeSingle()) as Row | null;
  if (!item || !rule.from.includes(item.status) || (action === "approve" && !canApprove(item.key))
    || ((action === "take_over" || action === "delegate") && !canAssign(item.key))) return false;
  if (action === "delegate") {
    if (!assignee) return false;
    const member = must(await db.from("memberships").select("role").eq("workspace_id", ws).eq("user_id", assignee)
      .is("revoked_at", null).maybeSingle()) as { role: (typeof COMMERCIAL)[number] } | null;
    if (!member || !COMMERCIAL.includes(member.role)) return false;
  }
  const won = must(await db.from("director_items").update({
    status: rule.to, note: reason || null, decided_by: userId, decided_at: new Date().toISOString(),
  }).eq("workspace_id", ws).eq("id", id).eq("status", item.status).select("id")) as unknown[];
  if (!won.length) return false;

  const patch = async (values: Record<string, unknown>) => must(await db.from("director_items").update(values).eq("workspace_id", ws).eq("id", id));
  const openTask = async (assignee: string | null) => {
    if (item.crm_task_id) {
      if (assignee) must(await db.from("tasks").update({ assignee_id: assignee }).eq("workspace_id", ws).eq("id", item.crm_task_id));
      return;
    }
    // Vence no fim do dia da operação: nascer vencida dispararia alerta de atraso.
    const space = must(await db.from("workspaces").select("timezone").eq("id", ws).single()) as { timezone: string };
    const task = must(await db.from("tasks").insert({
      workspace_id: ws, opportunity_id: item.opportunity_id, assignee_id: assignee,
      title: `${item.next_action}: ${item.title}`.slice(0, 300),
      due_at: zonedToIso(`${today(space.timezone)}T23:59`, space.timezone),
    }).select("id").single()) as { id: string };
    await patch({ crm_task_id: task.id });
  };
  try {
    if (action === "approve") {
      if (item.round >= MAX_ROUNDS && (item.agent_task_id || item.skill_task_id)) await openTask(null);
      else if (item.agent_task_id) {
        if (!await retryTask(db, ws, item.agent_task_id, userId)) throw new Error("A execução não pode mais ser reprocessada.");
      } else {
        const run = await runSkill(db, ws, item, userId);
        if (run) await patch({ skill_task_id: run });
        else await openTask(null);
      }
    }
    if (action === "take_over" || action === "delegate") {
      for (const task of [item.agent_task_id, item.skill_task_id]) if (task) await cancelTask(db, ws, task);
      await openTask(action === "delegate" ? assignee! : userId);
    }
    // Rejeitar, pausar ou devolver tira da fila o que ainda está aberto.
    if (action === "reject" || action === "pause" || action === "return") {
      if (item.skill_task_id) await cancelTask(db, ws, item.skill_task_id);
      if (item.crm_task_id) {
        must(await db.from("tasks").delete().eq("workspace_id", ws).eq("id", item.crm_task_id).is("done_at", null));
        await patch({ crm_task_id: null });
      }
    }
  } catch (e) {
    // Sem o efeito, a decisão não vale: o item volta ao que era e pode ser decidido de novo.
    console.error(JSON.stringify({ level: "error", director: ws, message: e instanceof Error ? e.message : String(e) }));
    await patch({ status: item.status });
    return false;
  }
  return true;
}

/**
 * Resolver bloqueio: recalcula a pontuação com os dados atuais. Os bloqueios vêm das regras (carteira protegida,
 * descadastro, prazo): só somem se a causa foi resolvida. Devolve null se liberou, senão o que ainda falta.
 */
export async function unblockItem(db: SupabaseClient, ws: string, id: string, userId: string, note: string) {
  const reason = note.trim().slice(0, 500);
  if (!reason) return "Escreva o que foi resolvido.";
  const item = must(await db.from("director_items").select("opportunity_id,dependency,status,note").eq("workspace_id", ws).eq("id", id).maybeSingle()) as
    { opportunity_id: string | null; dependency: string | null; status: string; note: string | null } | null;
  if (!item?.dependency || !["suggested", "approved", "returned"].includes(item.status)) return "Este item não tem bloqueio em aberto.";
  if (item.opportunity_id) {
    await recalculate(db, ws, { opportunityId: item.opportunity_id });
    const opp = must(await db.from("opportunities").select("score_detail").eq("workspace_id", ws).eq("id", item.opportunity_id).single()) as
      { score_detail: { blocks?: string[] } | null };
    if (opp.score_detail?.blocks?.length) return `Ainda bloqueada: ${opp.score_detail.blocks.join("; ")}.`;
  }
  // Item replanejado continua marcado, para a regeração não trazer o bloqueio de volta.
  const replanned = item.note?.startsWith(REPLANNED);
  const rows = must(await db.from("director_items").update({
    dependency: null, note: `${replanned ? `${REPLANNED}. ` : ""}Bloqueio resolvido: ${reason}`.slice(0, 500), decided_by: userId,
  }).eq("workspace_id", ws).eq("id", id).eq("status", item.status).select("id")) as unknown[];
  return rows.length ? null : "O item mudou de situação. Atualize a página.";
}

/**
 * Item aprovado cuja execução falhou volta para decisão, uma vez por falha. Nada é reexecutado sozinho:
 * a nova rodada precisa de nova aprovação e, no limite, só sai como tarefa de pessoa.
 */
export async function replan(db: SupabaseClient, ws: string, now = new Date()) {
  const since = new Date(now.getTime() - 2 * 86_400_000).toISOString().slice(0, 10);
  const r = await db.from("director_items").select("id,round,agent_task_id,skill_task_id,crm_task_id,decided_at")
    .eq("workspace_id", ws).eq("status", "approved").gte("day", since).limit(500);
  if (r.error) {
    if (missingTable(r.error)) return 0;
    throw new Error(r.error.message);
  }
  const items = r.data as { id: string; round: number; agent_task_id: string | null; skill_task_id: string | null; crm_task_id: string | null; decided_at: string }[];
  const ids = items.flatMap((i) => (i.crm_task_id ? [] : i.skill_task_id ?? i.agent_task_id ?? []));
  if (!ids.length) return 0;
  const failed = new Map((must(await db.from("agent_tasks").select("id,finished_at").eq("workspace_id", ws).eq("status", "failed").in("id", ids)) as
    { id: string; finished_at: string }[]).map((t) => [t.id, t.finished_at]));
  let count = 0;
  for (const i of items) {
    const at = failed.get((i.skill_task_id ?? i.agent_task_id)!);
    // Falha anterior à aprovação é a que se mandou refazer.
    if (i.crm_task_id || !at || new Date(at).getTime() <= new Date(i.decided_at).getTime()) continue;
    const round = i.round + 1, last = round >= MAX_ROUNDS;
    const rows = must(await db.from("director_items").update({
      status: "returned", round, note: `${REPLANNED} após falha na execução (rodada ${round} de ${MAX_ROUNDS}).`,
      next_action: last ? "Tratar como tarefa de pessoa" : "Conferir o erro e aprovar de novo",
      dependency: last ? `Falhou ${round} vezes: aprovar agora cria tarefa de pessoa.` : "A execução anterior falhou.",
    }).eq("workspace_id", ws).eq("id", i.id).eq("status", "approved").eq("round", i.round).select("id")) as unknown[];
    count += rows.length;
  }
  return count;
}

export type Outcome = "tarefa concluída" | "falhou" | "contato registrado" | "pedido fechado";
type Linked = { id: string; day: string; opportunity_id: string | null; agent_task_id: string | null; crm_task_id: string | null; skill_task_id?: string | null };

/** O que aconteceu de fato, lido dos registros ligados (nunca declarado pelo plano). `until` = último instante que conta. */
export async function outcomes(db: SupabaseClient, ws: string, items: Linked[], until = new Date()) {
  const out = new Map<string, Outcome>();
  if (!items.length) return out;
  const sinceOf = (i: Linked) => Date.parse(`${String(i.day).slice(0, 10)}T00:00:00-03:00`);
  const from = new Date(Math.min(...items.map(sinceOf))).toISOString();
  const ids = (values: (string | null | undefined)[]) => [...new Set(values.flatMap((v) => v ?? []))].slice(0, 500);
  const read = async <T>(table: string, cols: string, column: string, values: string[]) =>
    values.length ? must(await db.from(table).select(cols).eq("workspace_id", ws).in(column, values).limit(1000)) as unknown as T[] : [];
  const oppIds = ids(items.map((i) => i.opportunity_id));
  const [tasks, agentTasks, activities] = await Promise.all([
    read<{ id: string; done_at: string | null }>("tasks", "id,done_at", "id", ids(items.map((i) => i.crm_task_id))),
    read<{ id: string; status: string }>("agent_tasks", "id,status", "id", ids(items.flatMap((i) => [i.agent_task_id, i.skill_task_id]))),
    oppIds.length ? must(await db.from("activities").select("opportunity_id,occurred_at").eq("workspace_id", ws).in("opportunity_id", oppIds)
      .in("kind", ["contact_manual", "return_manual"]).gte("occurred_at", from).order("occurred_at", { ascending: false }).limit(1000)) as
      { opportunity_id: string; occurred_at: string }[] : [],
  ]);
  // Mesma regra de "pedido" da meta: perdida, reaberta, cancelada ou excluída não conta.
  const { opps } = await loadOpportunities(db, ws, `won_at.gte.${from}`);
  const sales = await loadSales(db, ws, opps.filter((o) => oppIds.includes(o.id)).map((o) => o.id));
  for (const i of items) {
    const since = sinceOf(i);
    const inside = (at: unknown) => !!at && new Date(at as string).getTime() >= since && new Date(at as string).getTime() <= until.getTime();
    const agent = [i.agent_task_id, i.skill_task_id].map((id) => agentTasks.find((t) => t.id === id)?.status).find(Boolean);
    const result: Outcome | null = opps.some((o) => o.id === i.opportunity_id && inside(o.won_at) && isOrder(o, sales)) ? "pedido fechado"
      : activities.some((a) => a.opportunity_id === i.opportunity_id && inside(a.occurred_at)) ? "contato registrado"
      : inside(tasks.find((t) => t.id === i.crm_task_id)?.done_at) || agent === "done" ? "tarefa concluída"
      : agent === "failed" ? "falhou" : null;
    if (result) out.set(i.id, result);
  }
  return out;
}
