import { buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { APPROVER_LABEL, type MarginPolicy } from "@/modules/sales/margin-policy";
import { Back } from "../back";
import { createPolicy, togglePolicy } from "./actions";

export default async function Page({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { supabase, role, workspace } = await requireContext(["owner", "commercial_manager"]);
  const { data, error } = await supabase.from("margin_policies").select("*").eq("workspace_id", workspace.id).order("created_at").limit(500);
  const rows = (data ?? []) as MarginPolicy[];
  const quantity = (p: MarginPolicy) => [p.min_quantity && `de ${p.min_quantity}`, p.max_quantity && `até ${p.max_quantity}`].filter(Boolean).join(" ");
  return (
    <>
      <PageHeader title="Regras de margem" hint="Só elevam a exigência. Abaixo do piso geral ou do produto, continua valendo apenas a aprovação do proprietário."><Back /></PageHeader>
      <Flash params={await searchParams} />
      {error ? <Empty>Regras indisponíveis: a migração 0056 ainda não foi aplicada. O piso geral e o do produto continuam valendo.</Empty> : (
        <div className="grid grid-cols-1 gap-4">
          {!rows.length ? <Empty>Nenhuma regra por segmento, quantidade ou campanha.</Empty> : (
            <Table head={["Regra", "Margem mínima", "Segmento", "Campanha", "Quantidade", "Aprova", ""]}>
              {rows.map((p) => (
                <tr key={p.id}>
                  <td>{p.name}{!p.active && " (desativada)"}</td><td>{(p.min_margin_bps / 100).toLocaleString("pt-BR")}%</td>
                  <td>{p.segment ?? "qualquer"}</td><td>{p.campaign ?? "qualquer"}</td><td>{quantity(p) || "qualquer"}</td><td>{APPROVER_LABEL[p.approver]}</td>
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
                <Field label="Segmento da empresa"><input className={inputCls} name="segment" maxLength={80} /></Field>
                <Field label="Campanha (utm_campaign ou ID)"><input className={inputCls} name="campaign" maxLength={120} /></Field>
                <Field label="Quantidade mínima"><input className={inputCls} name="min_quantity" type="number" min={1} /></Field>
                <Field label="Quantidade máxima"><input className={inputCls} name="max_quantity" type="number" min={1} /></Field>
                <div className="self-end"><button className={buttonCls}>Criar regra</button></div>
              </form>
              <p className="mt-2 text-xs text-stone-600">Informe ao menos segmento, campanha ou quantidade. A quantidade é a do item com mais unidades. A regra vale também para propostas já publicadas, no envio e no aceite.</p>
            </Card>
          )}
        </div>
      )}
    </>
  );
}
