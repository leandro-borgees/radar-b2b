/** Regras puras das cadências. */
import { NEGOTIATION_STAGES } from "@/modules/whatsapp/eligibility";
import type { Channel, Purpose } from "./eligibility";

export type Step = { day: number; channel: Channel; title: string; template: string };
export const PURPOSE_LABEL: Record<Purpose, string> = {
  post_sale: "Pesquisa pós-venda",
  prospecting: "Prospecção", inbound: "Atendimento de inbound", proposal: "Proposta", repurchase: "Recompra", partner: "Parceria",
};
export const REEVALUATION = "Reavaliação";
export const REEVALUATE_MIN = 30;
export const REEVALUATE_MAX = 90;

const s = (day: number, channel: Channel, title: string, template = ""): Step => ({ day, channel, title, template });
/** Template vazio = mensagem contextual gerada a partir dos fatos da oportunidade. */
export const DEFAULT_CADENCES: { name: string; purpose: Purpose; steps: Step[] }[] = [
  { name: "Prospecção", purpose: "prospecting", steps: [
    s(0, "call", "Identificar o responsável por ligação ou e-mail"),
    s(3, "email", "Apresentação relevante"),
    s(7, "email", "Verificar interesse", "Olá! Sou da {minha_empresa}. Conseguiu ver minha mensagem sobre brindes para a {empresa}? Se outra pessoa cuida disso, pode me indicar?"),
    s(12, "email", "Encerrar educadamente", "Olá! Sou da {minha_empresa}. Para não insistir, encerro por aqui. Se a {empresa} precisar de brindes, fico à disposição."),
  ] },
  { name: "Inbound", purpose: "inbound", steps: [
    s(1, "email", "Retorno D+1: qualificar o pedido"),
    s(3, "call", "Retorno D+3: acompanhar interesse"),
    s(7, "email", "Retorno D+7: último acompanhamento", "Olá! Sou da {minha_empresa}. Ainda podemos ajudar a {empresa} com o pedido? Se preferir retomar depois, é só avisar."),
  ] },
  { name: "Proposta", purpose: "proposal", steps: [
    s(2, "email", "Confirmar recebimento da proposta"),
    s(5, "call", "Tirar dúvidas da proposta"),
    s(10, "email", "Fechar ou ajustar a proposta"),
  ] },
  { name: "Recompra", purpose: "repurchase", steps: [s(0, "email", "Retomar contato com cliente"), s(7, "call", "Levantar próxima ocasião")] },
  { name: "Parceria", purpose: "partner", steps: [
    s(0, "email", "Apresentar a proposta de parceria"), s(5, "call", "Conversar sobre a parceria"),
    s(12, "email", "Encerrar ou agendar", "Olá! Sou da {minha_empresa}. Faz sentido agendar uma conversa sobre parceria com a {empresa}? Se não for o momento, sem problema."),
  ] },
  { name: REEVALUATION, purpose: "prospecting", steps: [s(0, "other", "Reavaliar elegibilidade antes de novo contato")] },
];

export function parseSteps(raw: unknown): Step[] {
  if (!Array.isArray(raw)) return [];
  const channels: Channel[] = ["email", "call", "whatsapp", "linkedin", "visit", "other"];
  return raw.flatMap((x: Partial<Step>) => (Number.isInteger(x?.day) && x.day! >= 0 && channels.includes(x.channel!) && x.title
    ? [{ day: x.day!, channel: x.channel!, title: String(x.title), template: String(x.template ?? "") }] : []))
    .sort((a, b) => a.day - b.day);
}

const DAY = 86_400_000;
export const firstAt = (start: Date, steps: Step[]) => new Date(start.getTime() + (steps[0]?.day ?? 0) * DAY);
/** Respeita o intervalo entre passos mesmo quando o anterior saiu atrasado. */
export function nextAt(start: Date, steps: Step[], done: number, now: Date): Date | null {
  const next = steps[done + 1];
  if (!next) return null;
  return new Date(Math.max(start.getTime() + next.day * DAY, now.getTime() + (next.day - steps[done].day) * DAY));
}

export type StopFacts = {
  purpose: Purpose;
  stageKind: string; stageName: string;
  replied: boolean; blocked: string | null; needsTriage: boolean; protectedAccount: boolean; needsHuman: boolean;
};
/** Motivo para encerrar (stopped) ou pausar (paused); null segue. */
export function stopReason(f: StopFacts): { status: "stopped" | "paused"; reason: string } | null {
  const stop = (reason: string) => ({ status: "stopped" as const, reason });
  if (f.blocked) return stop(f.blocked);
  if (f.stageKind === "won") return stop("Oportunidade ganha");
  if (f.stageKind === "lost") return stop("Oportunidade perdida ou recusada");
  const negotiating = f.purpose === "proposal" ? f.stageName === "Negociação" : NEGOTIATION_STAGES.includes(f.stageName);
  if (negotiating) return stop("Negociação em andamento");
  if (f.replied) return stop("Houve resposta");
  if (f.needsTriage) return stop("Aguardando triagem da carteira");
  if (f.protectedAccount) return stop("Conta em carteira protegida");
  return f.needsHuman ? { status: "paused", reason: "Precisa de intervenção humana" } : null;
}

/** Agenda prevista, para pré-visualização. Nada é gravado. */
export const simulate = (steps: Step[], start: Date) =>
  steps.map((step) => ({ ...step, at: new Date(start.getTime() + step.day * DAY).toISOString() }));
