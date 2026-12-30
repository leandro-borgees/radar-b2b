/**
 * Definições únicas da tela "Leads novos". Funções puras, sem banco.
 * "Tem contato" é sobre o dado existir e estar utilizável; "pode abordar" é sobre ter permissão
 * para usar esse dado agora. Permissão desconhecida não conta como permissão (LGPD).
 */
export type LeadContact = {
  email: string | null; phone: string | null; status?: string | null;
  whatsapp_permission?: string | null; validation_level?: string | null;
};
export type LeadState = "novo" | "abordado" | "respondeu" | "descartado";

const USABLE_STATUS = new Set(["discovered", "probable", "validated"]);
const usable = (c: LeadContact) => !!(c.email || c.phone) && USABLE_STATUS.has(c.status ?? "discovered");

/** Existe um dado de contato gravado e não invalidado/desatualizado/inelegível. */
export function hasContact(contacts: LeadContact[]): boolean {
  return contacts.some(usable);
}

/** Só WhatsApp exige permissão explícita (transactional/marketing); e-mail usável já pode ser usado. */
export function canApproach(contacts: LeadContact[]): boolean {
  return contacts.some((c) => {
    if (!usable(c)) return false;
    if (c.email) return true;
    return !!c.phone && ["transactional", "marketing"].includes(c.whatsapp_permission ?? "unknown");
  });
}

export type ContactTier = "pode_abordar" | "tem_sem_permissao" | "sem_contato";
/** O que decide a ordem da lista e os 3 contadores que reconciliam com o total. */
export function contactTier(contacts: LeadContact[]): ContactTier {
  if (canApproach(contacts)) return "pode_abordar";
  if (hasContact(contacts)) return "tem_sem_permissao";
  return "sem_contato";
}
export const TIER_RANK: Record<ContactTier, number> = { pode_abordar: 0, tem_sem_permissao: 1, sem_contato: 2 };
export const TIER_LABEL: Record<ContactTier, string> = {
  pode_abordar: "Pode abordar agora", tem_sem_permissao: "Tem contato, sem permissão", sem_contato: "Sem contato utilizável",
};
export const TIER_HINT: Record<ContactTier, string> = {
  pode_abordar: "contato com permissão de WhatsApp confirmada ou e-mail usável",
  tem_sem_permissao: "tem telefone ou e-mail, mas sem permissão de WhatsApp confirmada e sem e-mail usável",
  sem_contato: "nenhum dado de contato utilizável foi encontrado ainda",
};

export function leadState(o: {
  stageKind: "open" | "won" | "lost"; firstResponseAt: string | null;
  approached: boolean; /** outreach enviado/feito manualmente, ou contato manual registrado */
}): LeadState {
  if (o.stageKind === "lost") return "descartado";
  if (o.firstResponseAt) return "respondeu";
  if (o.approached) return "abordado";
  return "novo";
}
export const STATE_LABEL: Record<LeadState, string> = {
  novo: "Novo", abordado: "Abordado", respondeu: "Respondeu", descartado: "Descartado",
};
export const STATE_TONE: Record<LeadState, "neutral" | "good" | "warn" | "bad"> = {
  novo: "warn", abordado: "neutral", respondeu: "good", descartado: "bad",
};

/** Ramo em linguagem humana. Nunca mostra CNAE cru como se fosse o ramo. */
export function humanSegment(c: { segment: string | null; prospect_segment: string | null; cnae: string | null }): string {
  return c.segment?.trim() || c.prospect_segment?.trim() || "Ramo não informado";
}

/** null: não há feira ligada a este lead. "passada": há feira, mas já aconteceu (não é prioridade por proximidade). */
export type Proximity = "ate_30" | "31_90" | "mais_90" | "passada" | null;
export function fairProximity(eventStartsOn: string | null, now: Date): Proximity {
  if (!eventStartsOn) return null;
  const days = Math.round((Date.parse(eventStartsOn) - now.getTime()) / 86_400_000);
  if (days < 0) return "passada";
  if (days <= 30) return "ate_30";
  if (days <= 90) return "31_90";
  return "mais_90";
}
export const PROXIMITY_LABEL: Record<Exclude<Proximity, null>, string> = {
  ate_30: "Feira em até 30 dias", "31_90": "Feira em 31–90 dias", mais_90: "Feira há mais de 90 dias", passada: "Feira já aconteceu",
};

/** "Lead novo" por janela de criação, sem se misturar com "empresa nova" (pode não ter virado oportunidade). */
export function isNewWithin(createdAt: string, days: number, now: Date): boolean {
  return Date.parse(createdAt) >= now.getTime() - days * 86_400_000;
}

/** "Não abordado": nenhuma marca de contato, resposta ou descarte. */
export const isUnapproached = (state: LeadState) => state === "novo";

/** Plural simples em português para textos de contador ("1 lead" / "2 leads"). */
export const plural = (n: number, singular: string, pluralForm = `${singular}s`) => (n === 1 ? singular : pluralForm);
