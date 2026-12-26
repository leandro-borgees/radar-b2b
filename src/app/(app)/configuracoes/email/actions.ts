"use server";
import { revalidatePath } from "next/cache";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { alertSchema } from "@/modules/alerts/settings";
import { emailSchema, parseSettings } from "@/modules/cadence/settings";

const PATH = "/configuracoes/email";

export async function saveEmail(form: FormData) {
  const { supabase, workspace, role } = await requireContext(["owner", "commercial_manager"]);
  const text = (n: string) => String(form.get(n) ?? "").trim();
  const number = (n: string) => (text(n) ? Number(text(n)) : NaN);
  const email = emailSchema.safeParse({
    mode: text("mode"), fromName: text("from_name"), fromEmail: text("from_email"), replyTo: text("reply_to"),
    inbound: form.get("inbound") === "on", footer: text("footer"), dailyLimit: number("daily_limit"),
    startHour: number("start_hour"), endHour: number("end_hour"),
  });
  if (!email.success) return fail(PATH, "Confira os endereços, o limite (0 a 200) e os horários.");
  const e = email.data;
  if (e.startHour >= e.endHour) return fail(PATH, "O fim da janela de envio precisa ser depois do início.");
  if (e.mode !== "off" && (!e.fromEmail || !e.footer)) return fail(PATH, "Para ligar, informe o remetente e a identificação do rodapé.");
  if (e.inbound && !e.replyTo) return fail(PATH, "Informe o endereço de resposta do provedor.");

  const holidays = text("holidays").split(/[\s,;]+/).filter(Boolean);
  const sla = { startHour: number("sla_start"), endHour: number("sla_end"), workDays: form.getAll("days").map(Number), holidays, minutes: number("sla_minutes") };
  const parsed = parseSettings({ sla }).calendar;
  // Valor inválido volta ao padrão na leitura: aqui é recusado.
  if (JSON.stringify([parsed.startHour, parsed.endHour, parsed.workDays, parsed.holidays, parsed.minutes])
    !== JSON.stringify([sla.startHour, sla.endHour, sla.workDays, sla.holidays, sla.minutes])) {
    return fail(PATH, "Expediente inválido: horários, ao menos um dia, datas AAAA-MM-DD e prazo em minutos.");
  }

  const current = await supabase.from("radar_settings").select("channels").eq("workspace_id", workspace.id).maybeSingle();
  if (current.error) return fail(PATH, "Não foi possível ler as configurações.");
  const channels = (current.data?.channels ?? {}) as Record<string, unknown>;
  const previous = parseSettings(channels).email;
  // Envio automático é decisão do proprietário.
  if (role !== "owner" && e.mode === "auto" && previous.mode !== "auto") return fail(PATH, "Só o proprietário liga o envio automático.");
  const { error } = await supabase.from("radar_settings").upsert({
    workspace_id: workspace.id, channels: { ...channels, email: { ...e, autoSince: e.mode !== "auto" ? "" : previous.autoSince || new Date().toISOString() }, sla, auto_enroll: form.get("auto_enroll") === "on" },
    updated_at: new Date().toISOString(),
  }, { onConflict: "workspace_id" });
  if (error) return fail(PATH, "Não foi possível salvar.");
  revalidatePath(PATH);
  done(PATH, "Configurações salvas.");
}

/** Destinatários recebem dados da operação: só o proprietário define. */
export async function saveAlerts(form: FormData) {
  const { supabase, workspace } = await requireContext(["owner"]);
  const alerts = alertSchema.safeParse({
    enabled: form.get("enabled") === "on",
    recipients: String(form.get("recipients") ?? "").split(/[\s,;]+/).filter(Boolean),
    categories: form.getAll("categories").map(String),
    cooldownMinutes: Number(form.get("cooldown")), quietStart: Number(form.get("quiet_start")), quietEnd: Number(form.get("quiet_end")),
  });
  if (!alerts.success) return fail(PATH, "Confira os e-mails (até 5), o intervalo (15 a 1440 minutos) e as horas (0 a 23).");
  if (alerts.data.enabled && !alerts.data.recipients.length) return fail(PATH, "Para ligar os avisos, informe ao menos um destinatário.");
  const current = await supabase.from("radar_settings").select("channels").eq("workspace_id", workspace.id).maybeSingle();
  if (current.error) return fail(PATH, "Não foi possível ler as configurações.");
  const { error } = await supabase.from("radar_settings").upsert({
    workspace_id: workspace.id, channels: { ...(current.data?.channels as object ?? {}), alerts: alerts.data }, updated_at: new Date().toISOString(),
  }, { onConflict: "workspace_id" });
  if (error) return fail(PATH, "Não foi possível salvar.");
  revalidatePath(PATH);
  done(PATH, "Avisos salvos.");
}
