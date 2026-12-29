import { Empty, Flash, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";

type Query = { ok?: string; erro?: string };

export default async function Page({ searchParams }: { searchParams: Promise<Query> }) {
  const params = await searchParams;
  await requireContext(COMMERCIAL);
  return (
    <>
      <PageHeader title="Carteira e pós-venda" />
      <Flash params={params} />
      <Empty>Esta seção foi descontinuada.</Empty>
    </>
  );
}
