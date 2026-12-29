import type { SupabaseClient } from "@supabase/supabase-js";
import { Table } from "@/components/ui";

const money = (cents: number) => (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/** Última leitura automática (0062). Sem a tabela ou sem permissão, não mostra nada. */
export async function SyncedExternal({ supabase, ws }: { supabase: SupabaseClient; ws: string }) {
  const { data, error } = await supabase.from("ad_external_campaigns").select("external_id,name,status,currency,daily_budget_cents,seen_at,removed_at")
    .eq("workspace_id", ws).order("changed_at", { ascending: false }).limit(50);
  if (error || !data?.length) return null;
  return (
    <Table head={["Campanha (última leitura)", "Situação", "Moeda", "Verba diária", "Vista em"]}>
      {data.map((c) => (
        <tr key={c.external_id}>
          <td>{c.name}</td><td>{c.removed_at ? "não está mais na conta" : c.status}</td><td>{c.currency ?? "não informada"}</td>
          <td>{c.daily_budget_cents === null ? "não informada" : money(Number(c.daily_budget_cents))}</td>
          <td>{new Date(c.seen_at).toLocaleDateString("pt-BR")}</td>
        </tr>
      ))}
    </Table>
  );
}
