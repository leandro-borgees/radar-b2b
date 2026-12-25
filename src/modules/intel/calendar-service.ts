/** Persistência do calendário. Importar e copiar nunca sobrescrevem o que já existe. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { fairLeadDays } from "./rules";
import { BASE_EVENTS, READ_ON } from "./calendar";

async function insertMissing(db: SupabaseClient, rows: object[]) {
  if (!rows.length) return 0;
  const { data, error } = await db.from("calendar_events")
    .upsert(rows, { onConflict: "workspace_id,name,year", ignoreDuplicates: true }).select("id");
  if (error) throw new Error(error.message);
  return data.length;
}

export function importBase(db: SupabaseClient, workspaceId: string, rules?: Record<string, unknown>) {
  const lead = rules ? fairLeadDays(rules) : 75;
  return insertMissing(db, BASE_EVENTS.map((e) => ({
    ...e, workspace_id: workspaceId, lead_days: e.category === "fair" ? lead : 75,
    verified_at: e.date_status === "confirmed" ? `${READ_ON}T12:00:00Z` : null,
  })));
}

/** O ano seguinte herda nome e mês, sem dias: toda data volta a ser estimada. */
export async function copyYear(db: SupabaseClient, workspaceId: string, from: number) {
  const { data, error } = await db.from("calendar_events")
    .select("name,month,category,segment,city,lead_days").eq("workspace_id", workspaceId).eq("year", from).eq("active", true).limit(500);
  if (error) throw new Error(error.message);
  return insertMissing(db, data.map((e) => ({
    ...e, workspace_id: workspaceId, year: from + 1, source_name: `Copiado de ${from} (conferir na fonte)`, date_status: "estimated",
  })));
}
