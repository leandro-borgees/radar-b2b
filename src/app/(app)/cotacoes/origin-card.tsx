import { Card, Table } from "@/components/ui";
import { brl } from "@/lib/format";
import type { CostSource } from "@/modules/kits/costs";
import { originOf, sourceLabel, type ItemCost, type Origins } from "@/modules/sales/origins";
import { COST_FIELDS, type Item } from "@/modules/sales/pricing";

const costText = (c: ItemCost) => `${brl(c.unit_cost_cents)} · ${c.from === "fornecedor"
  ? `fornecedor ${c.supplier}, versão ${c.version}, faixa ${c.min_quantity}+` : sourceLabel(c.from)}`;

/** Só na tela interna: origem de cada valor de cada item e dos totais da versão salva. */
export function OriginCard({ items, costs }: { items: Item[]; costs: Record<string, unknown> }) {
  const origins = costs.value_origins as Origins | null | undefined;
  const suppliers = (costs.cost_sources ?? []) as CostSource[];
  return (
    <Card title="Origem dos valores (interno, o cliente não vê)">
      {!("value_origins" in costs) && <p className="mb-2 text-sm text-stone-600">A origem por campo passa a ser registrada com a migração 0064.</p>}
      <Table head={["Item", "Quantidade", "Preço unitário", "Variante", "Gravação", "Custo unitário"]}>
        {items.map((i, n) => {
          const o = originOf(i, origins);
          const supplier = suppliers.find((s) => s.product_id === i.product_id);
          const cost = o.cost ?? (supplier ? { ...supplier, from: "fornecedor" as const } : null);
          const cell = (value: string, source: string) => <td className="p-2">{value}<span className="block text-xs text-stone-600">origem: {source}</span></td>;
          return (
            <tr key={n} className="align-top">
              {cell(i.description, sourceLabel(o.from("description")))}
              {cell(String(i.quantity), sourceLabel(o.from("quantity")))}
              {cell(brl(i.unit_price_cents), sourceLabel(o.from("unit_price_cents")))}
              {i.variant ? cell(i.variant, sourceLabel(o.from("variant"))) : <td className="p-2">sem variante</td>}
              {i.engraving ? cell(i.engraving, sourceLabel(o.from("engraving"))) : <td className="p-2">sem gravação</td>}
              <td className="p-2">{cost ? costText(cost) : "origem não registrada"}</td>
            </tr>
          );
        })}
      </Table>
      <ul className="mt-2 text-sm">
        {([["freight_cents", "Frete cobrado"], ["discount_cents", "Desconto"], ...COST_FIELDS.map(([k, label]) => [k, `Custo de ${label}`])] as [keyof Origins["totals"], string][])
          .map(([k, label]) => (
            <li key={k}>{label}: {(costs.pending_costs as string[] | null)?.includes(k) ? "não informado" : `origem ${sourceLabel(origins?.totals?.[k])}`}</li>
          ))}
      </ul>
    </Card>
  );
}
