import { Card, Flash, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";
import { Tabs } from "../parts";
import { ImportForm } from "./form";

export default async function Page({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const { data, error } = await supabase.from("events").select("id,name,edition").eq("workspace_id", workspace.id)
    .order("created_at", { ascending: false }).limit(100);
  if (error) throw new Error(error.message);
  return (
    <>
      <PageHeader title="Importar expositores" hint="Nada é gravado antes da confirmação" />
      <Tabs />
      <Flash params={await searchParams} />
      <Card><ImportForm events={data} /></Card>
    </>
  );
}
