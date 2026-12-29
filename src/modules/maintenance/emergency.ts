/**
 * Pausa de emergência (tabela `emergency_stops`): bloqueia todo efeito externo futuro, por canal,
 * inclusive o que uma pessoa pediu. É diferente da interrupção de rotina (pause.ts).
 *
 * Continuam permitidos, de propósito: a pausa de campanha de anúncio (só reduz gasto), leituras (importações, coletas, consultas de status),
 * rascunhos e registros locais, textos gerados por IA (não saem sozinhos) e os avisos operacionais
 * por e-mail ao próprio dono (modules/alerts/send.ts).
 *
 * Use sempre o cliente service_role: sob RLS uma linha escondida pareceria "sem emergência".
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Job } from "@/lib/jobs";
import { ProviderError, type Fetch } from "@/modules/ads/http";

export const CHANNEL_LABEL = {
  all: "Tudo", whatsapp: "WhatsApp", email: "E-mail comercial", ads: "Anúncios e conversões",
  media: "Geração paga de imagem e vídeo", research: "Pesquisa paga na web", integrations: "Alterações em integrações",
} as const;
export type Channel = keyof typeof CHANNEL_LABEL;

export const EMERGENCY = "Retido pela pausa de emergência: nada foi enviado.";
export const UNREADABLE = "Não foi possível conferir a pausa de emergência: nada foi enviado.";

export class EmergencyHold extends Error {
  constructor(readonly channel: Channel) { super(EMERGENCY); }
}

/** `available: false` = migração 0026 ausente. Quem vai produzir efeito externo trata como bloqueio. */
export async function emergencyState(db: SupabaseClient, ws: string): Promise<{ available: boolean; channels: Channel[] }> {
  const { data, error } = await db.from("emergency_stops").select("channels").eq("workspace_id", ws).maybeSingle();
  if (error) {
    if (error.code === "42P01" || error.code === "PGRST205") return { available: false, channels: [] };
    throw new Error(error.message);
  }
  return { available: true, channels: (data?.channels ?? []) as Channel[] };
}

export const covers = (channels: readonly string[], channel: Channel) => channels.includes("all") || channels.includes(channel);

/** Operações com emergência no canal, para agendadores não encherem o lote com quem está retido. */
export async function stoppedWorkspaces(db: SupabaseClient, channel: Channel): Promise<Set<string>> {
  const { data, error } = await db.from("emergency_stops").select("workspace_id, channels");
  if (error) {
    if (error.code === "42P01" || error.code === "PGRST205") return new Set();
    throw new Error(error.message);
  }
  return new Set((data ?? []).filter((r) => covers(r.channels as string[], channel)).map((r) => r.workspace_id as string));
}

/** Motivo do bloqueio ou null. Falha de leitura também bloqueia. Para conferir logo antes da chamada remota. */
export async function emergencyReason(db: SupabaseClient, ws: string, channel: Channel): Promise<string | null> {
  try {
    const state = await emergencyState(db, ws);
    // Sem a tabela não há como saber se alguém mandou parar: nada sai.
    if (!state.available) return UNREADABLE;
    return covers(state.channels, channel) ? EMERGENCY : null;
  } catch (e) {
    console.error(e);
    return UNREADABLE;
  }
}

/** Para jobs: lança EmergencyHold (o worker retém o job). Falha de leitura lança o erro comum (repete). */
export async function assertNotStopped(db: SupabaseClient, ws: string, channel: Channel) {
  const state = await emergencyState(db, ws);
  if (!state.available) throw new Error(UNREADABLE);
  if (covers(state.channels, channel)) throw new EmergencyHold(channel);
}

/**
 * fetch que recusa escrita durante a emergência, conferindo antes de cada chamada. Leituras passam
 * (GET, buscas do Google e troca de token), para a reconciliação não virar "resultado incerto".
 * 423 é tratado pelos chamadores como recusa: nada mudou.
 */
export function guardedFetch(db: SupabaseClient, ws: string, channel: Channel = "ads", f: Fetch = fetch): Fetch {
  return (async (input: Parameters<Fetch>[0], init?: Parameters<Fetch>[1]) => {
    const url = String(input instanceof Request ? input.url : input);
    const read = !init?.method || init.method === "GET" || /:search(Stream)?\b|oauth2|\/token\b|requestStatus:/.test(url);
    const reason = read ? null : await emergencyReason(db, ws, channel);
    if (reason) throw new ProviderError(reason, 423);
    return f(input, init);
  }) as Fetch;
}

/** Retém um job em execução sem gastar tentativa. */
export async function parkJob(db: SupabaseClient, job: Job & { run_at?: string; held_run_at?: string | null }, now = new Date()) {
  const { error } = await db.from("jobs").update({
    status: "pending", attempts: Math.max(0, job.attempts - 1), locked_at: null, last_error: EMERGENCY,
    held_at: now.toISOString(), held_run_at: job.held_run_at ?? job.run_at ?? now.toISOString(), run_at: HELD_UNTIL,
  }).eq("id", job.id).eq("status", "running").eq("attempts", job.attempts);
  if (error) throw new Error(error.message);
}

/** O job retido não é reivindicado: só a retomada define uma nova hora. */
export const HELD_UNTIL = "9999-01-01T00:00:00Z";
