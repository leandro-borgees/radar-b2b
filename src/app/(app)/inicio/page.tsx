import { Card, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";

export default async function Page() {
  const { workspace } = await requireContext();
  return (<><PageHeader title="Visão geral" hint={workspace.name} /><Card>Use o menu para acompanhar a operação.</Card></>);
}
