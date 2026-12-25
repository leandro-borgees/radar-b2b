import { PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";
import { MAX_LOOKUP } from "@/modules/prospecting/receita";
import { ListForm, SearchForm } from "./form";

// Vale também para as server actions da página (consultas externas demoram).
export const maxDuration = 60;

export default async function LocalizarPage() {
  await requireContext(COMMERCIAL);
  return (
    <div className="space-y-6">
      <PageHeader title="Localizar empresas"
        hint="Dados abertos do CNPJ, via Minha Receita. São atualizados periodicamente e podem estar defasados." />
      <SearchForm />
      <ListForm max={MAX_LOOKUP} />
    </div>
  );
}
