import { buttonCls, Card, Field, Flash, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { Back } from "../back";
import { saveOperation } from "./actions";
import { SiteProfile } from "./site-profile";

const BRAND = [["display_name", "Nome exibido"], ["primary_color", "Cor principal (#RRGGBB)"], ["logo_url", "Endereço do logo (https)"],
  ["contact_email", "E-mail de contato"], ["contact_phone", "Telefone de contato"], ["website", "Site"],
  ["tax_note", "Impostos na proposta (texto mostrado ao cliente)"]];
const RULES = [["quote_days", "Dias para cotação"], ["art_days", "Dias para arte"], ["supply_days", "Dias de insumo"],
  ["personalization_days", "Dias de personalização"], ["shipping_days", "Dias de envio"], ["buffer_days", "Folga em dias"]];

// Ler o site visita algumas páginas e chama a IA.
export const maxDuration = 300;

export default async function Page({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { workspace, role } = await requireContext(["owner", "commercial_manager"]);
  const rules = workspace.commercial_rules;
  return (
    <>
      <PageHeader title="Operação" hint={role === "owner" ? "Marca e regras comerciais" : "Somente o proprietário altera"}><Back /></PageHeader>
      <Flash params={await searchParams} />
      <form action={saveOperation}>
        <fieldset disabled={role !== "owner"} className="grid gap-4 lg:grid-cols-2">
          <Card title="Marca"><div className="grid gap-3">
            {BRAND.map(([name, label]) => <Field key={name} label={label}><input className={inputCls} name={name} defaultValue={workspace.brand?.[name] ?? ""} /></Field>)}
          </div></Card>
          <Card title="Regras comerciais"><div className="grid gap-3">
            <Field label="Margem mínima (%)"><input className={inputCls} type="number" step="0.01" min={0} max={99} name="min_margin_percent" defaultValue={(rules.min_margin_bps ?? 0) / 100} required /></Field>
            <Field label="Tributos, taxas e comissão (% sobre o total)"><input className={inputCls} type="number" step="0.01" min={0} max={99} name="fee_percent" defaultValue={(rules.fee_bps ?? 0) / 100} /></Field>
            {RULES.map(([name, label]) => <Field key={name} label={label}><input className={inputCls} type="number" min={0} max={365} name={name} defaultValue={rules[name] ?? 0} required /></Field>)}
          </div></Card>
          {role === "owner" && <button className={buttonCls + " lg:col-span-2"}>Salvar</button>}
        </fieldset>
      </form>
      <div className="mt-4">
        <SiteProfile key={workspace.brand?.ai_profile ?? ""} website={workspace.brand?.website ?? ""} saved={workspace.brand?.ai_profile ?? ""} canEdit={role === "owner"} />
      </div>
    </>
  );
}
