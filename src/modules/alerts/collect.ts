/**
 * O que merece aviso, lido dos sinais internos já existentes. Só contagens e identificadores:
 * nenhum nome ou contato de cliente vai para o e-mail.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { today } from "@/lib/format";
import { dailyLimit as aiLimit, tokensUsed } from "@/modules/agents/budget";
import { loadEmailSettings } from "@/modules/cadence/settings";
import { overdueReceivables } from "@/modules/production/finance";
import { waitingLeads } from "@/modules/crm/lead-alert";
import { loadBriefing } from "@/modules/director/briefing";
import { ALERT_KIND, HEARTBEAT_ALERT } from "@/modules/health/service";
import { fetchAll } from "@/modules/reports/fetch";
import { loadExclusions } from "@/modules/reports/sales";
import { dailyLimit as whatsappLimit } from "@/modules/whatsapp/context";
import { readySince } from "@/modules/processes/runs";
import { slaStatus } from "@/modules/skills/active";
import { revenueRisk } from "./revenue";
import { CATEGORIES, type Category } from "./settings";

export type Finding = { category: Category; title: string; path: string; ids: string[] };
type Row = { id: string };

/** Consumo de IA abaixo disto nunca é "anormal". */
const COST_FLOOR = 50_000;

export async function collect(db: SupabaseClient, ws: string, timeZone: string, now = new Date()): Promise<Finding[]> {
  const out: Finding[] = [];
  const add = (category: Category, ids: string[], title: string, path: string = CATEGORIES[category].path) => {
    if (ids.length) out.push({ category, title, path, ids });
  };
  const rows = <T = Row>(table: string, cols: string, apply: (q: Query) => Query) =>
    fetchAll<T>((a, b) => apply(db.from(table).select(cols).eq("workspace_id", ws) as unknown as Query).order("id").range(a, b));
  const ids = (r: Row[]) => r.map((x) => x.id);
  const day = today(timeZone, now);
  const dayAgo = new Date(now.getTime() - 86_400_000).toISOString();

  const leads = await waitingLeads(db, ws, timeZone, now);
  add("priority_lead", leads.map((l) => l.id), `${leads.length} lead(s) novo(s) sem resposta`);

  const late = leads.filter((l) => l.overdue);
  const followUps = await rows("tasks", "id", (q) => q.is("done_at", null).neq("kind", ALERT_KIND).lt("due_at", now.toISOString()));
  add("sla_overdue", [...late.map((l) => l.id), ...ids(followUps)],
    `Prazo vencido: ${late.length} primeira(s) resposta(s) e ${followUps.length} tarefa(s)`);

  // SLA da Skill: o da versão que está executando. Sem a migração das Skills, não há o que cobrar.
  const running = await rows<{ id: string; status: string; created_at: string; depends_on: string[] | null; input: { versionId?: string; dryRun?: boolean } }>("agent_tasks",
    "id,status,created_at,depends_on,input", (q) => q.in("kind", ["skill.run", "process.skill"]).in("status", ["queued", "running", "waiting_human", "waiting_approval"]));
  const real = running.filter((t) => !t.input?.dryRun && t.input?.versionId);
  if (real.length) {
    const versions = await rows<{ id: string; content: { slaMinutes?: number } }>("skill_versions", "id,content",
      (q) => q.in("id", [...new Set(real.map((t) => t.input.versionId!))])).catch((e: Error) => {
        if (/does not exist|schema cache/.test(e.message)) return [];
        throw e;
      });
    const before = [...new Set(real.flatMap((t) => t.depends_on ?? []))];
    const deps = new Map((before.length ? await rows<{ id: string; status: string; finished_at: string | null }>("agent_tasks", "id,status,finished_at",
      (q) => q.in("id", before)) : []).map((d) => [d.id, d]));
    const lateSkills = real.filter((t) => {
      const minutes = versions.find((v) => v.id === t.input.versionId)?.content.slaMinutes;
      const since = readySince(t, deps);
      return !!minutes && since !== null && slaStatus({ status: t.status, created_at: new Date(since) }, minutes, now).late;
    });
    add("sla_overdue", ids(lateSkills), `${lateSkills.length} execução(ões) de Skill com SLA estourado`, "/skills");
  }

  const risk = await revenueRisk(db, ws, timeZone, now);
  add("revenue_risk", risk.ids, `Receita em risco: ${risk.expiring.size} proposta(s) vencendo e ${risk.stalled.size} negócio(s) parado(s)`);

  // Sem a coluna de vencimento (0056) não há o que afirmar.
  const finance = await rows<{ quote_id: string; kind: string; amount_cents: number; due_on?: string | null }>("finance_entries", "*", (q) => q);
  let overdue = overdueReceivables(finance, day);
  if (overdue.length) {
    const { ids: excluded } = await loadExclusions(db, ws);
    const skip = new Set((await rows<{ id: string; opportunity_id: string }>("quotes", "id,opportunity_id", (q) => q.in("id", overdue.map((o) => o.quoteId))))
      .filter((x) => excluded.has(x.opportunity_id)).map((x) => x.id));
    overdue = overdue.filter((o) => !skip.has(o.quoteId));
  }
  add("overdue_receivable", overdue.map((o) => o.quoteId), `${overdue.length} orçamento(s) com recebimento atrasado`);

  const approvals = await rows("approvals", "id", (q) => q.eq("status", "pending"));
  add("pending_quote", ids(approvals), `${approvals.length} aprovação(ões) aguardando você`, "/comando/aprovacoes");
  const versions = await rows<{ quote_id: string; status: string }>("quote_versions", "quote_id,status", (q) => q.gte("created_at", new Date(now.getTime() - 30 * 86_400_000).toISOString()));
  const published = new Set(versions.filter((v) => v.status !== "draft").map((v) => v.quote_id));
  const drafts = [...new Set(versions.filter((v) => !published.has(v.quote_id)).map((v) => v.quote_id))];
  add("pending_quote", drafts, `${drafts.length} cotação(ões) em rascunho sem envio ao cliente`);

  const broken = await rows("connections", "id", (q) => q.eq("status", "error"));
  add("integration_off", ids(broken), `${broken.length} integração(ões) com erro`);

  const system = await rows<{ id: string; dedupe_key: string | null; title: string }>("tasks", "id,dedupe_key,title",
    (q) => q.eq("kind", ALERT_KIND).is("done_at", null));
  const stopped = system.filter((t) => t.dedupe_key?.startsWith(HEARTBEAT_ALERT));
  add("worker_heartbeat", ids(stopped), stopped[0]?.title ?? "");
  const other = system.filter((t) => !stopped.includes(t));
  add("persistent_error", ids(other), other.map((t) => t.title).join("; "), "/configuracoes/saude");
  const failed = await rows("agent_tasks", "id", (q) => q.eq("status", "failed").gte("finished_at", dayAgo));
  add("persistent_error", ids(failed), `${failed.length} tarefa(s) de agente falharam nas últimas 24 h`, "/comando");

  const reached: string[] = [];
  const count = async (scope: string, o: { like?: string; since?: string }) => {
    let q = db.from("webhook_events").select("dedupe_key", { count: "exact", head: true }).eq("workspace_id", ws).eq("provider", scope);
    if (o.like) q = q.like("dedupe_key", o.like);
    if (o.since) q = q.gte("received_at", o.since);
    const r = await q;
    if (r.error) throw new Error(r.error.message);
    return r.count ?? 0;
  };
  const { email } = await loadEmailSettings(db, ws);
  if (email.mode !== "off" && email.dailyLimit > 0 && await count("email_day", { like: `${ws}:${day}:%` }) >= email.dailyLimit) reached.push("e-mail");
  if (await count("wa_day", { since: dayAgo }) >= await whatsappLimit(db, ws)) reached.push("WhatsApp");
  const ceiling = await aiLimit(db, ws);
  const spent = await tokensUsed(db, ws, day);
  if (ceiling !== null && ceiling > 0 && spent >= ceiling) reached.push("IA");
  add("limit_reached", reached.map((r) => `${r}:${day}`), `Limite diário atingido: ${reached.join(", ")}`);

  const recommendations = await rows("ad_recommendations", "id", (q) => q.eq("status", "open"));
  add("campaign_off_target", ids(recommendations), `${recommendations.length} recomendação(ões) de mídia em aberto`);

  if (spent >= COST_FLOOR) {
    const weekAgo = new Date(Date.parse(`${day}T00:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10);
    const average = (await tokensUsed(db, ws, weekAgo) - spent) / 7;
    if (spent > 3 * average) add("abnormal_cost", [day], "Consumo de IA hoje acima de 3 vezes a média dos últimos 7 dias");
  }
  // Lê o briefing já gravado (este ciclo roda a cada minuto). Sem a migração 0032 não há o que avisar.
  const briefing = await loadBriefing(db, ws, "daily", day).catch(() => null);
  if (briefing) {
    add("briefing_ready", [day], "Briefing de hoje pronto");
    if (briefing.content.goal?.atRisk) add("goal_risk", [day], "Pedidos fechados abaixo do esperado no mês");
  }
  return out;
}
type Query = ReturnType<ReturnType<SupabaseClient["from"]>["select"]>;
