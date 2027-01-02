/**
 * Prontidão comercial (pedido do dono, 01/01/2027): indicador independente do cluster ABC — a
 * ausência de contato NUNCA rebaixa prioridade/cluster, só muda este indicador. Sempre calculado a
 * partir do que já está salvo (fato, fonte, histórico de enriquecimento, status) — sem coluna nova
 * no banco, sem custo de IA para exibir.
 *
 * Degraus (decisão de projeto, já que o pedido não define a relação entre eles):
 *  1. needs_investigation — fato ainda não confirmado ou sem fonte: não dá para confiar na oportunidade.
 *  2. needs_enrichment — fato confirmado, mas nenhum contato útil encontrado (ou só canal de
 *     vendas da própria empresa/contato obsoleto, que não servem para prospecção).
 *  3. institutional_contact_found — só um canal institucional genérico (telefone/e-mail geral).
 *  4. useful_contact_found — um canal comercial (comprador direto, departamento, canal de
 *     fornecedor ou WhatsApp) foi encontrado, mas ainda não verificado.
 *  5. ready_to_approach — o mesmo contato útil, já VERIFICADO (nunca automático: verified só vira
 *     true por conferência humana/posterior — nunca inventado).
 *  6. approached — o dono já aceitou o sinal (signals.status = "accepted").
 */
import { CONTACT_KINDS, type ContactKind } from "./commercial-knowledge";

export const READINESS_STATES = [
  "needs_investigation", "needs_enrichment", "institutional_contact_found",
  "useful_contact_found", "ready_to_approach", "approached",
] as const;
export type Readiness = (typeof READINESS_STATES)[number];

export const READINESS_LABEL: Record<Readiness, string> = {
  needs_investigation: "Necessita investigação",
  needs_enrichment: "Necessita enriquecimento",
  institutional_contact_found: "Contato institucional localizado",
  useful_contact_found: "Contato comercial relevante localizado",
  ready_to_approach: "Pronto para abordagem",
  approached: "Abordado",
};

const USEFUL_KINDS = new Set<ContactKind>(["direct_buyer", "department", "supplier_channel", "business_whatsapp"]);
const order = new Map(CONTACT_KINDS.map((c) => [c.kind, c.priority]));

/** `kind` vem de JSON já salvo (histórico): pode ser de versão antiga sem essa classificação — string solta, nunca confiar sem checar. */
export type ReadinessContact = { kind?: string; verified?: boolean };
const KNOWN_KINDS = new Set<string>(CONTACT_KINDS.map((c) => c.kind));
const isContactKind = (k: string): k is ContactKind => KNOWN_KINDS.has(k);

function bestContact(contacts: ReadinessContact[]): { kind: ContactKind; verified?: boolean } | null {
  const withKind = contacts.filter((c): c is { kind: ContactKind; verified?: boolean } => c.kind != null && isContactKind(c.kind));
  if (!withKind.length) return null;
  return [...withKind].sort((a, b) => (order.get(a.kind) ?? 99) - (order.get(b.kind) ?? 99))[0];
}

export function computeReadiness(s: {
  status: string; factLevel: string; sourceUrl: string | null; contacts: ReadinessContact[];
}): Readiness {
  if (s.status === "accepted") return "approached";
  if (s.factLevel !== "confirmed" || s.sourceUrl == null) return "needs_investigation";
  const best = bestContact(s.contacts);
  if (!best || !best.kind) return "needs_enrichment";
  if (USEFUL_KINDS.has(best.kind)) return best.verified ? "ready_to_approach" : "useful_contact_found";
  if (best.kind === "institutional") return "institutional_contact_found";
  return "needs_enrichment"; // sales_channel/press/stale/none não contam como contato útil para prospecção
}
