import { buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { APPROVER_LABEL, type MarginPolicy } from "@/modules/sales/margin-policy";
import { Back } from "../back";
import { createPolicy, togglePolicy } from "./actions";

export default async function Page({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { supabase, role, workspace } = await requireContext(["owner", "commercial_manager"]);
  const { data, error } = await supabase.from("margin_policies").select("*").eq("workspace_id", workspace.id).order("created_at").limit(500);
  const rows = (data ?? []) as MarginPolicy[];
  const { data: products } = await supabase.from("products").select("id,name").eq("workspace_id", workspace.id).order("name").limit(1000);
  const names = new Map((products ?? []).map((p) => [p.id as string, p.name as string]));
  const validity = (p: MarginPolicy) => [p.valid_from && `de ${date(p.valid_from)}`, p.valid_until && `até ${date(p.valid_until)}`].filter(Boolean).join(" ");
  const quantity = (p: MarginPolicy) => [p.min_quantity && `de ${p.min_quantity}`, p.max_quantity && `até ${p.max_quantity}`].filter(Boolean).join(" ");
  return (
    <>
      <PageHeader title="Regras de margem" hint="Só elevam a exigência; quando mais de uma se aplica, vale a maior margem e a alçada mais estrita. Abaixo do piso geral ou do produto, continua valendo apenas a aprovação do proprietário."><Back /></PageHeader>
      <Flash params={await searchParams} />
      {error ? <Empty>Regras indisponíveis: a migração 0056 ainda não foi aplicada. O piso geral e o do produto continuam valendo.</Empty> : (
        <div className="grid grid-cols-1 gap-4">
          {!rows.length ? <Empty>Nenhuma regra por segmento, quantidade ou campanha.</Empty> : (
            <Table head={["Regra", "Margem mínima", "Produto", "Segmento", "Campanha", "Quantidade", "Vigência", "Aprova", ""]}>
              {rows.map((p) => (
                <tr key={p.id}>
                  <td>{p.name}{!p.active && " (desativada)"}</td><td>{(p.min_margin_bps / 100).toLocaleString("pt-BR")}%</td>
                  <td>{p.product_id ? names.get(p.product_id) ?? "produto" : "qualquer"}</td><td>{p.segment ?? "qualquer"}</td><td>{p.campaign ?? "qualquer"}</td><td>{quantity(p) || "qualquer"}</td><td>{validity(p) || "sem prazo"}</td><td>{APPROVER_LABEL[p.approver]}</td>
                  <td>{role === "owner" && (
                    <form action={togglePolicy}>
                      <input type="hidden" name="id" value={p.id} /><input type="hidden" name="active" value={String(!p.active)} />
                      <button className={ghostCls}>{p.active ? "Desativar" : "Reativar"}</button>
                    </form>
                  )}</td>
                </tr>
              ))}
            </Table>
          )}
          {role === "owner" && (
            <Card title="Nova regra">
              <form action={createPolicy} className="grid gap-3 sm:grid-cols-3">
                <Field label="Nome"><input className={inputCls} name="name" required minLength={2} maxLength={80} /></Field>
                <Field label="Margem mínima (%)"><input className={inputCls} name="margin" required inputMode="decimal" /></Field>
                <Field label="Quem aprova abaixo dela">
                  <select className={inputCls} name="approver">{Object.entries(APPROVER_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
                </Field>
                <Field label="Produto">
                  <select className={inputCls} name="product_id" defaultValue=""><option value="">qualquer</option>{(products ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
                </Field>
                <Field label="Segmento da empresa"><input className={inputCls} name="segment" maxLength={80} /></Field>
                <Field label="Campanha (utm_campaign ou ID)"><input className={inputCls} name="campaign" maxLength={120} /></Field>
                <Field label="Quantidade mínima"><input className={inputCls} name="min_quantity" type="number" min={1} /></Field>
                <Field label="Quantidade máxima"><input className={inputCls} name="max_quantity" type="number" min={1} /></Field>
                <Field label="Vale a partir de"><input className={inputCls} name="valid_from" type="date" /></Field>
                <Field label="Vale até"><input className={inputCls} name="valid_until" type="date" /></Field>
                <div className="self-end"><button className={buttonCls}>Criar regra</button></div>
              </form>
              <p className="mt-2 text-xs text-stone-600">Informe ao menos produto, segmento, campanha ou quantidade. A quantidade é a do item com mais unidades; em regra de produto, a soma dos itens dele. A regra vale também para propostas já publicadas, no envio e no aceite.</p>
            </Card>
          )}
        </div>
      )}
    </>
  );
}
