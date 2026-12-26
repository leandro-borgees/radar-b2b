/** Alertas por e-mail ao operador, em radar_settings.channels.alerts (jsonb já existente). Nasce desligado. */
import { z } from "zod";

export const CATEGORIES = {
  priority_lead: { label: "Lead prioritário sem resposta", path: "/atendimento" },
  sla_overdue: { label: "Prazo vencido", path: "/hoje" },
  pending_quote: { label: "Cotação ou aprovação pendente", path: "/cotacoes" },
  overdue_receivable: { label: "Recebimento atrasado", path: "/cotacoes/financeiro" },
  integration_off: { label: "Integração com erro", path: "/configuracoes/conexoes" },
  worker_heartbeat: { label: "Processamento ficou parado", path: "/configuracoes/saude" },
  limit_reached: { label: "Limite atingido", path: "/comando" },
  persistent_error: { label: "Erro persistente", path: "/configuracoes/tarefas" },
  campaign_off_target: { label: "Campanha fora da meta", path: "/anuncios" },
  briefing_ready: { label: "Briefing do diretor", path: "/comando#briefing" },
  goal_risk: { label: "Meta do mês em risco", path: "/comando#briefing" },
  revenue_risk: { label: "Possível perda de receita", path: "/comando#briefing" },
  abnormal_cost: { label: "Consumo de IA fora do normal", path: "/comando" },
} as const;
export type Category = keyof typeof CATEGORIES;
export const CATEGORY_KEYS = Object.keys(CATEGORIES) as [Category, ...Category[]];

const hour = z.number().int().min(0).max(23);
export const alertSchema = z.object({
  enabled: z.boolean().default(false),
  recipients: z.array(z.email()).max(5).default([]),
  categories: z.array(z.enum(CATEGORY_KEYS)).default([...CATEGORY_KEYS]),
  /** Intervalo mínimo entre avisos da mesma categoria. */
  cooldownMinutes: z.number().int().min(15).max(1440).default(240),
  /** Silêncio de quietStart até quietEnd, no fuso da operação. Iguais = sem silêncio. */
  quietStart: hour.default(20),
  quietEnd: hour.default(8),
});
export type AlertSettings = z.infer<typeof alertSchema>;

/** Algo inválido vale como desligado. */
export function parseAlerts(channels: unknown): AlertSettings {
  const r = alertSchema.safeParse((channels as { alerts?: unknown } | null)?.alerts ?? {});
  return r.success ? r.data : alertSchema.parse({});
}

export function isQuiet(s: AlertSettings, hourNow: number) {
  if (s.quietStart === s.quietEnd) return false;
  return s.quietStart < s.quietEnd ? hourNow >= s.quietStart && hourNow < s.quietEnd : hourNow >= s.quietStart || hourNow < s.quietEnd;
}
