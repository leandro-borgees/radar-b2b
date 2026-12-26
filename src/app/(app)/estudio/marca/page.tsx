import Link from "next/link";
import { buttonCls, Card, Field, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { loadBrand, UNAVAILABLE } from "@/modules/marketing/brand";
import { saveBrandAction } from "../agencia-actions";

const ROLES = ["owner", "commercial_manager", "media", "sales"] as const;

export default async function BrandPage({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { supabase, workspace, role } = await requireContext(ROLES);
  const { available, brand } = await loadBrand(supabase, workspace.id);
  const canEdit = role !== "sales";
  const tones = Object.entries(brand?.channel_tones ?? {}).map(([k, v]) => `${k}: ${v}`).join("\n");
  const input = (name: string, label: string, value: string, rows?: number) => (
    <Field label={label}>
      {rows ? <textarea name={name} defaultValue={value} rows={rows} maxLength={2000} className={inputCls} />
        : <input name={name} defaultValue={value} maxLength={1000} className={inputCls} />}
    </Field>
  );
  return (
    <>
      <PageHeader title="Perfil de marca" hint="Orienta a escrita das peças. Fatos sobre produto continuam vindo só do catálogo.">
        <Link className={ghostCls} href="/estudio">Voltar</Link>
      </PageHeader>
      <Flash params={await searchParams} />
      {!available ? <p role="alert" className="text-sm">{UNAVAILABLE}</p> : (
        <Card title="Identidade">
          <form action={saveBrandAction} className="grid gap-3">
            <fieldset disabled={!canEdit} className="grid gap-3">
              {input("logo_url", "Endereço do logo (https)", brand?.logo_url ?? "")}
              {input("rights_note", "Direitos de uso do logo e das referências", brand?.rights_note ?? "")}
              {input("colors", "Cores (#RRGGBB, separadas por vírgula)", brand?.colors.join(", ") ?? "")}
              {input("voice", "Linguagem", brand?.voice ?? "")}
              {input("audience", "Audiência", brand?.audience ?? "")}
              {input("differentials", "Diferenciais (orientam a escrita; a afirmação precisa estar no catálogo)", brand?.differentials ?? "", 3)}
              {input("visual_references", "Referências de estilo (descreva o visual e a estrutura; não copie terceiros)", brand?.visual_references ?? "", 3)}
              {input("restrictions", "Termos proibidos (um por linha)", brand?.restrictions.join("\n") ?? "", 3)}
              {input("channel_tones", "Tom por canal (uma linha cada, ex.: instagram: leve)", tones, 4)}
              {canEdit && <div><button className={buttonCls}>Salvar</button></div>}
            </fieldset>
          </form>
        </Card>
      )}
    </>
  );
}
