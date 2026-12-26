/** Regras puras de envio. Revalidadas no momento do envio, nunca só no agendamento. */
export type Permission = "unknown" | "transactional" | "marketing" | "opted_out";
export type EligibilityInput = {
  now: Date; timeZone: string; permission: Permission; permissionAt: string | null; lastInboundAt: string | null;
  template: null | { kind: "quick_reply" | "provider_template"; category: string; internalApproved: boolean; providerStatus: string | null };
  automated: boolean; marketing: boolean; protectedAccount: boolean; negotiating: boolean; needsHuman: boolean;
  fromHour: number; toHour: number; lastAutomatedAt: string | null; contactAutomated7d: number;
  workspaceSent24h: number; dailyLimit: number;
};
/** temporary = vale tentar mais tarde. */
export type Block = { reason: string; temporary: boolean };

export const WINDOW_MS = 24 * 3600_000;
export const CADENCE_MS = 20 * 3600_000;
export const MAX_AUTOMATED_7D = 3;
export const DEFAULT_DAILY_LIMIT = 250;
export const NEGOTIATION_STAGES = ["Cotação", "Proposta enviada", "Negociação"];

export const windowOpen = (lastInboundAt: string | null, now = new Date()) =>
  !!lastInboundAt && now.getTime() - new Date(lastInboundAt).getTime() < WINDOW_MS;

export const localHour = (now: Date, timeZone: string) =>
  Number(new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(now));

const normalize = (s: string) =>
  s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();
const OPT_OUT = new Set(["sair", "parar", "stop", "pare", "descadastrar", "quero sair", "parar mensagens", "nao quero receber", "nao quero mais receber",
  "parem de me mandar mensagens", "pare de me mandar mensagens", "nao me mande mais mensagens", "nao me mandem mais mensagens",
  "nao envie mais mensagens", "nao enviem mais mensagens", "quero me descadastrar", "remova meu numero", "remover meu numero"]);
/** Só a mensagem inteira conta: "vou sair às 18h" não descadastra. */
export const isOptOut = (text: string | null) => !!text && OPT_OUT.has(normalize(text));

export function evaluate(i: EligibilityInput): Block | null {
  const no = (reason: string, temporary = false): Block => ({ reason, temporary });
  const open = windowOpen(i.lastInboundAt, i.now);
  const t = i.template;
  const isProviderTemplate = t?.kind === "provider_template";
  const marketing = i.marketing || t?.category === "marketing";
  const permitted = i.permission === "transactional" || i.permission === "marketing";

  if (i.permission === "opted_out") {
    // Só resposta humana, em texto livre, a quem voltou a escrever depois de sair.
    const wroteAgain = !!i.lastInboundAt && !!i.permissionAt && new Date(i.lastInboundAt) > new Date(i.permissionAt);
    if (i.automated || t || !open || !wroteAgain) return no("Contato pediu para não receber mensagens.");
  }
  if (isProviderTemplate && (!t.internalApproved || t.providerStatus !== "APPROVED")) {
    return no("Modelo sem aprovação interna ou não aprovado pela Meta.");
  }
  if (i.automated && t && !t.internalApproved) return no("Modelo da automação sem aprovação interna.");
  if (!open && !isProviderTemplate) return no("Fora da janela de 24h: use um modelo aprovado.");
  if (marketing && i.permission !== "marketing" && (i.automated || !!t)) return no("Sem permissão para marketing.");
  if (!open && !permitted) return no("Sem permissão registrada para contato fora da janela.");
  if (marketing && (i.automated || t) && i.protectedAccount) return no("Conta em carteira protegida.");

  if (i.automated) {
    if (!permitted) return no("Sem permissão registrada para automação.");
    if (i.needsHuman) return no("Conversa aguardando atendimento humano.", true);
    if (marketing && i.negotiating) return no("Há negociação ativa: prospecção suspensa.");
    const hour = localHour(i.now, i.timeZone);
    if (hour < i.fromHour || hour >= i.toHour) return no("Fora do horário de envio.", true);
    if (i.lastAutomatedAt && i.now.getTime() - new Date(i.lastAutomatedAt).getTime() < CADENCE_MS) return no("Cadência: houve automação recente.", true);
    if (i.contactAutomated7d >= MAX_AUTOMATED_7D) return no("Limite semanal de automações do contato.", true);
  }
  return i.workspaceSent24h >= i.dailyLimit ? no("Limite diário de envios atingido.", true) : null;
}
