/** Fatos da própria operação por consultas determinísticas. `db` é o cliente do usuário (RLS vale). */
import type { SupabaseClient } from "@supabase/supabase-js";
import { date } from "@/lib/format";
import { searchTerm } from "@/modules/crm/util";
import { companyQuery } from "./rules";

export type Fact = { ref: string; text: string; href: string };
type Ws = { id: string; timezone: string };
type Result = { data: unknown; error: { message: string } | null; count?: number | null };

function must<T>(r: Result) {
  if (r.error) throw new Error(r.error.message);
  return r as { data: T; count?: number | null };
}

export async function collectFacts(db: SupabaseClient, ws: Ws, question: string, now = new Date()): Promise<Fact[]> {
  const iso = now.toISOString();
  const head = (table: string) => db.from(table).select("id", { count: "exact", head: true }).eq("workspace_id", ws.id);
  const rows = (table: string, cols: string) => db.from(table).select(cols).eq("workspace_id", ws.id);
  const counts = await Promise.all([
    head("companies"),
    head("signals").eq("status", "new"),
    head("opportunities").is("won_at", null).is("loss_reason", null),
    head("opportunities").is("won_at", null).is("loss_reason", null).lt("next_action_at", iso),
    head("tasks").is("done_at", null),
    head("tasks").is("done_at", null).lte("due_at", iso),
    head("agent_tasks").eq("status", "waiting_human"),
    head("agent_tasks").eq("status", "failed"),
  ]);
  const labels: [string, string][] = [
    ["Empresas cadastradas", "/empresas"], ["Sinais novos para triar", "/sinais"], ["Oportunidades em aberto", "/funil"],
    ["Retornos atrasados", "/hoje"], ["Tarefas em aberto", "/comando#tarefas"], ["Tarefas vencidas", "/comando#tarefas"],
    ["Tarefas de agente pedindo revisão", "/agentes?status=waiting_human"], ["Tarefas de agente com falha", "/agentes?status=failed"],
  ];
  const facts: Omit<Fact, "ref">[] = counts.map((c, i) => ({ text: `${labels[i][0]}: ${must(c).count ?? 0}`, href: labels[i][1] }));

  type Signal = { company_name: string; description: string; occurs_on: string | null; city: string | null };
  type Opp = { id: string; title: string; score: number | null; next_action: string | null; next_action_at: string | null };
  type Task = { title: string; due_at: string | null; opportunity_id: string | null };
  const signalFact = (s: Signal) => ({
    text: `Sinal de ${s.company_name}: ${s.description.slice(0, 120)} (${s.occurs_on ? date(s.occurs_on) : "sem data"}, ${s.city || "cidade não informada"})`,
    href: "/sinais",
  });
  const oppFact = (o: Opp) => ({
    text: `Oportunidade "${o.title.slice(0, 100)}": pontuação ${o.score ?? "não informada"}, próxima ação ${o.next_action?.slice(0, 80) || "não informada"}` +
      (o.next_action_at ? ` em ${date(o.next_action_at, ws.timezone)}` : ""),
    href: `/funil/${o.id}`,
  });
  const oppCols = "id,title,score,next_action,next_action_at";
  const signalCols = "company_name,description,occurs_on,city";

  // A empresa citada vem primeiro: o texto enviado à IA é cortado do fim.
  const query = companyQuery(question);
  if (query) {
    let found: { id: string; name: string; city: string | null }[] = [];
    for (const name of query.names) {
      const term = searchTerm(name);
      if (!term) continue;
      found = must<typeof found>(await rows("companies", "id,name,city").ilike("name", `%${term}%`).order("name").limit(3)).data;
      if (found.length) break;
    }
    if (!found.length && query.quoted) facts.unshift({ text: `Nenhuma empresa cadastrada com "${query.names[0]}" no nome`, href: "/empresas" });
    for (const c of found) {
      const [opps, signals] = await Promise.all([
        rows("opportunities", oppCols).eq("company_id", c.id).order("created_at", { ascending: false }).limit(3),
        rows("signals", signalCols).ilike("company_name", c.name.replace(/[\\%_]/g, "\\$&")).order("created_at", { ascending: false }).limit(3),
      ]);
      facts.unshift({ text: `Empresa ${c.name}, ${c.city || "cidade não informada"}`, href: `/empresas/${c.id}` },
        ...must<Opp[]>(opps).data.map(oppFact), ...must<Signal[]>(signals).data.map(signalFact));
    }
  }

  const [signals, opps, tasks] = await Promise.all([
    rows("signals", signalCols).eq("status", "new").order("created_at", { ascending: false }).limit(5),
    rows("opportunities", oppCols).is("won_at", null).is("loss_reason", null).order("score", { ascending: false, nullsFirst: false }).limit(5),
    rows("tasks", "title,due_at,opportunity_id").is("done_at", null).order("due_at", { ascending: true, nullsFirst: false }).limit(5),
  ]);
  facts.push(...must<Signal[]>(signals).data.map(signalFact), ...must<Opp[]>(opps).data.map(oppFact),
    ...must<Task[]>(tasks).data.map((t) => ({
      text: `Tarefa "${t.title.slice(0, 100)}": ${t.due_at ? `vence ${date(t.due_at, ws.timezone)}` : "sem prazo"}`,
      href: t.opportunity_id ? `/funil/${t.opportunity_id}` : "/comando#tarefas",
    })));
  return facts.map((f, i) => ({ ref: `F${i + 1}`, ...f }));
}
