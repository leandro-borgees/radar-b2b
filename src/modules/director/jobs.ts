/**
 * Agenda por horário local (scheduleAgents é por intervalo). Só com o diretor ligado e sem pausa.
 * Uma chave por dia e tentativa: repetir o ciclo não duplica; falha é refeita com espera, até 3 vezes.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { createTask } from "@/modules/agents/runtime";
import type { ModuleJobs } from "@/lib/jobs";
import { parseSettings } from "@/modules/cadence/settings";
import { previousMonth, previousWeek } from "./review";
import { dueDay, parseBriefing } from "./config";
import { replan } from "./decisions";

const ATTEMPTS = 3, WAIT_MINUTES = 10;
const must = <T>(r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};

async function once(db: SupabaseClient, ws: string, kind: "director.briefing" | "director.review" | "director.close", title: string, period: string,
  input: Record<string, unknown>, now: Date) {
  const key = `${kind}:${period}`;
  const found = must(await db.from("agent_tasks").select("status,finished_at").eq("workspace_id", ws).eq("kind", kind)
    .like("dedupe_key", `${key}:%`).order("dedupe_key", { ascending: false }).limit(ATTEMPTS)) as { status: string; finished_at: string | null }[];
  const last = found[0];
  if (last) {
    if (last.status !== "failed" || found.length >= ATTEMPTS) return;
    if (now.getTime() - new Date(last.finished_at ?? now).getTime() < found.length * WAIT_MINUTES * 60_000) return;
  }
  await createTask(db, ws, { agent: "director", kind, title, input, priority: 90, dedupeKey: `${key}:${found.length + 1}` });
}

export async function scheduleDirector(db: SupabaseClient, now = new Date()) {
  const on = must(await db.from("agent_configs").select("workspace_id").eq("agent", "director").eq("enabled", true).limit(1000)) as { workspace_id: string }[];
  for (const { workspace_id: ws } of on) {
    // Uma operação com problema não impede as outras.
    try {
      const settings = must(await db.from("radar_settings").select("channels,automations_paused").eq("workspace_id", ws).maybeSingle()) as
        { channels: unknown; automations_paused: boolean } | null;
      if (settings?.automations_paused) continue;
      await replan(db, ws, now);
      const space = must(await db.from("workspaces").select("timezone").eq("id", ws).single()) as { timezone: string };
      const cfg = parseBriefing(settings?.channels, space.timezone);
      const { calendar } = parseSettings(settings?.channels);
      const day = dueDay(cfg, now, calendar);
      if (!day) continue;
      await once(db, ws, "director.briefing", "Briefing do diretor", day, { day }, now);
      // Revisão da semana anterior no primeiro dia em que der (pausa na segunda não a perde). Uma por semana.
      await once(db, ws, "director.review", "Revisão semanal do diretor", previousWeek(day).from, {}, now);
      await once(db, ws, "director.close", "Fechamento mensal do diretor", previousMonth(day).from, {}, now);
    } catch (e) {
      console.error(JSON.stringify({ level: "error", director: ws, message: e instanceof Error ? e.message : String(e) }));
    }
  }
}

export const jobs: ModuleJobs = { handlers: {}, schedule: (db) => scheduleDirector(db) };
