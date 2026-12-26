/** Leituras que uma Skill pode pedir. O nome escolhe uma consulta fixa; o modelo nunca escolhe nem parametriza. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { recall } from "@/modules/companies/memory";
import { today } from "@/lib/format";
import { SKILL_TOOLS } from "./contract";

type Query = { table: string; columns: string; order: string; only?: Record<string, unknown> };
const QUERIES: Record<(typeof SKILL_TOOLS)[number], Query> = {
  "companies.read": { table: "companies", columns: "name,domain,city,state", order: "created_at" },
  "crm.read": { table: "opportunities", columns: "title,signal_reason,next_action,score_class", order: "created_at" },
  "catalog.read": { table: "products", columns: "name,material,min_quantity", order: "created_at", only: { published: true, available: true } },
  "knowledge.read": { table: "knowledge_entries", columns: "topic,answer,audience", order: "created_at" },
  "orders.read": { table: "past_orders", columns: "item,quantity,ordered_on,event_name", order: "ordered_on" },
  "calendar.read": { table: "calendar_events", columns: "name,year,month", order: "year" },
  "ads.read": { table: "campaigns", columns: "name,channel,status,daily_budget_cents", order: "created_at" },
  "records.read": { table: "signals", columns: "company_name,source_url,fact_level,status", order: "created_at" },
};
export const SAMPLE = 20;

/** `subject`: empresa ou cliente citado na entrada, para as leituras que dependem dele. Sempre uma amostra. */
export async function readTool(db: SupabaseClient, ws: string, name: string, subject?: string) {
  const query = QUERIES[name as keyof typeof QUERIES];
  if (!query) throw new Error(`Ferramenta sem executor: ${name}`);
  let q = db.from(query.table).select(query.columns).eq("workspace_id", ws);
  for (const [column, value] of Object.entries(query.only ?? {})) q = q.eq(column, value);
  const like = subject?.trim().replace(/[\\%_]/g, "\\$&");
  if (like && name === "companies.read") q = q.ilike("name", `%${like}%`);
  if (like && name === "orders.read") {
    const found = await db.from("companies").select("id").eq("workspace_id", ws).ilike("name", `%${like}%`).limit(SAMPLE);
    if (found.error) throw new Error(found.error.message);
    q = q.in("company_id", (found.data as { id: string }[]).map((c) => c.id));
  }
  const { data, error } = await q.order(query.order, { ascending: false }).limit(SAMPLE);
  if (error) throw new Error(error.message);
  const rows = data as unknown as Record<string, unknown>[];
  // Uma única empresa identificada: junta os poucos fatos vigentes dela, com fonte (memória R3-09).
  if (like && name === "companies.read" && rows.length === 1) {
    const found = await db.from("companies").select("id").eq("workspace_id", ws).ilike("name", `%${like}%`).limit(2);
    if (found.error) throw new Error(found.error.message);
    if (found.data.length === 1) {
      const facts = await recall(db, ws, found.data[0].id as string, "prospecting", today());
      if (facts.length) return [{ ...rows[0], memoria: facts.map((f) => ({ kind: f.kind, key: f.key, value: f.value, confidence: f.confidence, source: f.source })) }];
    }
  }
  return rows;
}
