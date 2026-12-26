/**
 * Configuração por operação em radar_settings.channels (jsonb que já existia; sem migração).
 * Tudo começa desligado; ler algo inválido também dá desligado.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { DEFAULT_CALENDAR, type Calendar } from "@/modules/scoring/sla";

const hour = z.number().int().min(0).max(24);
export const emailSchema = z.object({
  /** off: nada; manual: alguém clica em enviar; auto: o worker envia os passos de cadência elegíveis. */
  mode: z.enum(["off", "manual", "auto"]).default("off"),
  fromName: z.string().max(80).default(""),
  fromEmail: z.union([z.literal(""), z.email()]).default(""),
  replyTo: z.union([z.literal(""), z.email()]).default(""),
  /** true: replyTo é uma caixa do próprio provedor e as respostas chegam pelo webhook. */
  inbound: z.boolean().default(false),
  /** Identificação exigida no rodapé: razão social e endereço. */
  footer: z.string().max(400).default(""),
  dailyLimit: z.number().int().min(0).max(200).default(20),
  startHour: hour.default(9),
  endHour: hour.default(18),
  /** Quando o automático foi ligado: rascunhos anteriores não saem sozinhos. */
  autoSince: z.string().default(""),
});
export type EmailSettings = z.infer<typeof emailSchema>;

const calendarSchema = z.object({
  startHour: hour, endHour: hour,
  workDays: z.array(z.number().int().min(0).max(6)).min(1),
  holidays: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)),
  minutes: z.number().int().min(1).max(10_000),
}).refine((c) => c.startHour < c.endHour);

export function parseSettings(channels: unknown): { email: EmailSettings; calendar: Calendar; autoEnroll: boolean } {
  const c = (channels ?? {}) as { email?: unknown; sla?: unknown; auto_enroll?: unknown };
  const email = emailSchema.safeParse(c.email ?? {});
  const calendar = calendarSchema.safeParse({ ...DEFAULT_CALENDAR, ...(c.sla as object ?? {}) });
  return {
    email: email.success ? email.data : emailSchema.parse({}),
    calendar: calendar.success ? calendar.data : DEFAULT_CALENDAR,
    autoEnroll: c.auto_enroll === true,
  };
}

/** Falha de leitura vale como configuração padrão (desligado). */
export async function loadEmailSettings(db: SupabaseClient, ws: string) {
  const { data, error } = await db.from("radar_settings").select("channels").eq("workspace_id", ws).maybeSingle();
  return parseSettings(error ? null : data?.channels);
}
