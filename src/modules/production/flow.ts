import type { Item } from "@/modules/sales/pricing";

export const STATUS_LABEL = {
  awaiting_supply: "Aguardando insumo", supply_ordered: "Insumo pedido", in_production: "Em produção",
  quality_check: "Qualidade", shipped: "Expedida", delivered: "Entregue", rework: "Retrabalho", cancelled: "Cancelada",
} as const;
export type Status = keyof typeof STATUS_LABEL;

const NEXT: Record<Status, Status[]> = {
  awaiting_supply: ["supply_ordered", "in_production", "cancelled"],
  supply_ordered: ["in_production", "cancelled"],
  in_production: ["quality_check", "cancelled"],
  quality_check: ["shipped", "rework", "cancelled"],
  shipped: ["delivered", "rework"],
  delivered: ["rework"],
  rework: ["in_production", "quality_check", "cancelled"],
  cancelled: [],
};
/** O parceiro informa andamento; cancelar é decisão de quem contratou. */
export const nextStatuses = (from: Status, partner = false) => (NEXT[from] ?? []).filter((s) => !partner || s !== "cancelled");

/** Especificação entregue ao parceiro: sem preço, desconto ou dados do cliente. */
export const productionSpec = (items: Item[]) => ({
  items: items.map(({ description, variant, engraving, quantity }) => ({ description, variant, engraving, quantity })),
});
