/** Leitura leve para o diretor: não importa processos nem agentes (evita ciclo). */
import type { SupabaseClient } from "@supabase/supabase-js";
import { addDays } from "@/modules/radar/deadline";

export const missingTable = (e: { code?: string; message: string }) =>
  e.code === "42P01" || e.code === "PGRST205" || /relation .* does not exist|could not find the table/i.test(e.message);

const must = <T>(r: { data: T; error: { message: string; code?: string } | null }): T => {
  if (r.error) throw Object.assign(new Error(r.error.message), { code: r.error.code });
  return r.data;
};

/** Passos vencidos ou vencendo hoje. */
export async function dueSteps(db: SupabaseClient, ws: string, day: string) {
  const plans = must(await db.from("seasonal_plans").select("id,event_name,edition").eq("workspace_id", ws)
    .in("status", ["planned", "approved"]).limit(200)) as { id: string; event_name: string; edition: number }[];
  if (!plans.length) return [];
  const steps = must(await db.from("seasonal_steps").select("id,plan_id,title,due_on,done_at").eq("workspace_id", ws)
    .in("plan_id", plans.map((p) => p.id)).is("done_at", null).lte("due_on", day).gte("due_on", addDays(day, -60))
    .order("due_on").limit(20)) as { id: string; plan_id: string; title: string; due_on: string }[];
  return steps.map((s) => {
    const p = plans.find((x) => x.id === s.plan_id)!;
    return { id: s.id, title: `${p.event_name} ${p.edition}: ${s.title}`, dueOn: s.due_on.slice(0, 10) };
  });
}
