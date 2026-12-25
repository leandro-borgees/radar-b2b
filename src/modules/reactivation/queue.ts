/** Fila de reativação calculada a partir do histórico de pedidos. */
export type PastOrder = { company_id: string; contact_id: string | null; ordered_on: string; item: string;
  quantity: number | null; event_name: string | null; art_reference: string | null; external_key: string };
export type ReasonKind = "recorrencia" | "evento" | "arte" | "quantidade" | "item";
export const REASON_LABEL: Record<ReasonKind, string> = {
  recorrencia: "Recorrência", evento: "Evento", arte: "Arte", quantidade: "Quantidade", item: "Item",
};
export type QueueItem = { companyId: string; contactId: string | null; kind: ReasonKind; reason: string;
  suggestedOn: string; last: PastOrder; orders: number };

const DAY = 86400000;
export const addDays = (day: string, n: number) => new Date(Date.parse(day) + n * DAY).toISOString().slice(0, 10);

export function buildQueue(orders: PastOrder[]): QueueItem[] {
  const by = new Map<string, PastOrder[]>();
  for (const o of orders) (by.get(o.company_id) ?? by.set(o.company_id, []).get(o.company_id)!).push(o);
  return [...by.entries()].map(([companyId, list]) => {
    list.sort((a, b) => a.ordered_on.localeCompare(b.ordered_on));
    const last = list[list.length - 1];
    const days = [...new Set(list.map((o) => o.ordered_on))];
    const gaps = days.slice(1).map((d, i) => (Date.parse(d) - Date.parse(days[i])) / DAY).sort((a, b) => a - b);
    const gap = gaps.length ? gaps[Math.floor((gaps.length - 1) / 2)] : 0;
    const qty = last.quantity ? `${last.quantity} un. de ` : "";
    let kind: ReasonKind, reason: string, suggestedOn: string;
    if (gap >= 30) {
      kind = "recorrencia";
      reason = `Compra a cada ~${gap} dias; último pedido: ${qty}${last.item}`;
      suggestedOn = addDays(last.ordered_on, Math.max(0, gap - 30));
    } else if (last.event_name) {
      kind = "evento";
      reason = `Comprou ${qty}${last.item} para ${last.event_name}; possível próxima edição (confirmar)`;
      suggestedOn = addDays(last.ordered_on, 365 - 45);
    } else {
      kind = last.art_reference ? "arte" : last.quantity ? "quantidade" : "item";
      reason = `Último pedido: ${qty}${last.item}${last.art_reference ? `; arte ${last.art_reference} pode ser reaproveitada` : ""}`;
      suggestedOn = addDays(last.ordered_on, 365 - 30);
    }
    const contactId = [...list].reverse().find((o) => o.contact_id)?.contact_id ?? null;
    return { companyId, contactId, kind, reason, suggestedOn, last, orders: list.length };
  }).sort((a, b) => a.suggestedOn.localeCompare(b.suggestedOn));
}

export const PERMISSION_LABEL: Record<string, string> = {
  unknown: "sem permissão registrada", transactional: "somente transacional", marketing: "aceita marketing", opted_out: "descadastrado",
};
/** Por que a abordagem não pode rodar. `block` é a resposta de automationBlock. */
export function eligibility(i: { contactId: string | null; permission: string | null; protected: boolean; block: string | null; suppressed?: boolean }) {
  if (i.protected) return { manual: false, automation: false, why: "Conta protegida" };
  if (i.permission === "opted_out") return { manual: false, automation: false, why: "Contato descadastrado" };
  if (i.suppressed) return { manual: false, automation: false, why: "Contato na lista de supressão" };
  if (!i.contactId) return { manual: true, automation: false, why: "Sem contato vinculado" };
  if (i.permission !== "marketing") return { manual: true, automation: false, why: "Sem permissão de marketing no WhatsApp" };
  if (i.block) return { manual: true, automation: false, why: i.block };
  return { manual: true, automation: true, why: null };
}

export function baseDraft(contactName: string | null, operation: string, item: QueueItem) {
  return `Olá${contactName ? `, ${contactName.split(" ")[0]}` : ""}! Aqui é da ${operation}. ` +
    `Lembramos do seu pedido de ${item.last.item}${item.last.event_name ? ` para ${item.last.event_name}` : ""}. ` +
    `Você tem alguma ação ou evento chegando em que possamos ajudar? Posso preparar uma nova cotação.`;
}
