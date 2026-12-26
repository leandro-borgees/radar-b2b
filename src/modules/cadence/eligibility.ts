/**
 * Regra única de contato, usada pela interface, pelas ações, pelo job e pelo agente.
 * Descadastro ou supressão vale para todos os canais: não se troca de canal para contornar.
 */
import { suppressionValues } from "@/modules/contacts/suppression";

export type Channel = "email" | "call" | "whatsapp" | "linkedin" | "visit" | "other";
export const CHANNEL_NAME: Record<Channel, string> = {
  email: "E-mail", call: "Ligação", whatsapp: "WhatsApp", linkedin: "LinkedIn", visit: "Visita", other: "Outro",
};
export type Purpose = "prospecting" | "inbound" | "proposal" | "repurchase" | "partner" | "post_sale";
export type Suppression = { channel: string; value: string };
export type Contactable = { email: string | null; phone: string | null; whatsapp_permission: string; status?: string | null };

/** Mesma normalização da frente de contatos (e-mail minúsculo; telefone E.164 com e sem o 9º dígito). */
export const contactValues = (c: { email: string | null; phone: string | null }) => [
  ...(c.email ? suppressionValues("email", c.email) : []), ...(c.phone ? suppressionValues("phone", c.phone) : []),
];

export function contactBlock(c: Contactable, suppressions: Suppression[]): string | null {
  if (c.whatsapp_permission === "opted_out") return "Contato pediu descadastro";
  const mine = new Set(contactValues(c));
  const hit = suppressions.some((s) => suppressionValues("any", s.value).some((v) => mine.has(v)));
  return hit ? "Contato na lista de supressão" : null;
}

/** null = pode contatar por este canal. */
export function channelBlock(channel: Channel, c: Contactable | null, suppressions: Suppression[], purpose: Purpose): string | null {
  if (c) {
    const blocked = contactBlock(c, suppressions);
    if (blocked) return blocked;
    if (["invalid", "ineligible"].includes(c.status ?? "")) return "Contato marcado como inválido ou inelegível";
  }
  if (channel === "email" && !c?.email) return "Sem e-mail cadastrado";
  if (channel === "call" && !c?.phone) return "Sem telefone cadastrado";
  if (channel === "whatsapp") {
    if (!c?.phone) return "Sem telefone cadastrado";
    // "Somente atendimento" cobre resposta a quem procurou e proposta, nunca prospecção fria.
    const ok = c.whatsapp_permission === "marketing"
      || (c.whatsapp_permission === "transactional" && (purpose === "inbound" || purpose === "proposal"));
    if (!ok) return "Sem permissão registrada para WhatsApp";
  }
  return null;
}
/** Bloqueio que encerra a cadência, ao contrário de um dado apenas ausente. */
export const isHardBlock = (reason: string | null) => !!reason && !reason.startsWith("Sem e-mail") && !reason.startsWith("Sem telefone");
