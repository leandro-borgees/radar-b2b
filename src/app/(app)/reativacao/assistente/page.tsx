import { Card, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";
import { Assistant } from "../forms";

export default async function Page() {
  await requireContext(COMMERCIAL);
  return (
    <>
      <PageHeader title="Assistente de texto" hint="Sugestões para revisão. Não aprova preço, prazo, arte, anúncio nem envio. Telefones, e-mails e documentos são mascarados antes do envio à IA; nomes não." />
      <Card><Assistant /></Card>
    </>
  );
}
