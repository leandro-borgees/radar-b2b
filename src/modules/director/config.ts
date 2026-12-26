/** Agenda do briefing em radar_settings.channels.briefing (jsonb já existente). Sem banco. */
import { z } from "zod";
import { isoToZoned } from "@/modules/crm/util";
import { DEFAULT_CALENDAR, isBusinessDay, type Calendar } from "@/modules/scoring/sla";

export const validZone = (zone: string) => {
  try { new Intl.DateTimeFormat("en-US", { timeZone: zone }); return true; } catch { return false; }
};

export const briefingSchema = z.object({
  enabled: z.boolean().default(true),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).catch("08:00").default("08:00"),
  /** Vazio = fuso da operação. */
  timezone: z.string().refine((z) => z === "" || validZone(z)).catch("").default(""),
  /** 0 = domingo. */
  days: z.array(z.number().int().min(0).max(6)).default([1, 2, 3, 4, 5]),
});
export type BriefingConfig = z.infer<typeof briefingSchema>;

export function parseBriefing(channels: unknown, workspaceZone: string): BriefingConfig {
  const r = briefingSchema.safeParse((channels as { briefing?: unknown } | null)?.briefing ?? {});
  const cfg = r.success ? r.data : briefingSchema.parse({});
  return { ...cfg, timezone: cfg.timezone || workspaceZone };
}

/** Dia (no fuso configurado) cujo briefing já pode sair; null se não é dia ou ainda não deu a hora. Feriado não conta. */
export function dueDay(cfg: BriefingConfig, now: Date, calendar: Calendar = DEFAULT_CALENDAR) {
  if (!cfg.enabled) return null;
  const local = isoToZoned(now.toISOString(), cfg.timezone);
  const day = local.slice(0, 10);
  return local.slice(11) >= cfg.time && isBusinessDay(day, { ...calendar, workDays: cfg.days }) ? day : null;
}
