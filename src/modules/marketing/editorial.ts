/** Calendário editorial. A data comemorativa vem do calendário (módulo seasonal); o briefing é o do estúdio. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { missingTable } from "@/modules/seasonal/due";
import { loadBrand, UNAVAILABLE } from "./brand";

export const OBJECTIVES = {
  awareness: "Reconhecimento", capture: "Captação", conversion: "Conversão", repurchase: "Recompra",
} as const;

export type Item = {
  id: string; day: string; theme: string; objective: keyof typeof OBJECTIVES; segment: string | null; channel: string;
  product_id: string | null; calendar_event_id: string | null; owner_id: string | null; brief_id: string | null; status: string;
};
const COLS = "id,day,theme,objective,segment,channel,product_id,calendar_event_id,owner_id,brief_id,status";

export async function loadItems(db: SupabaseClient, ws: string, from: string) {
  const { data, error } = await db.from("editorial_items").select(COLS).eq("workspace_id", ws).gte("day", from)
    .neq("status", "cancelled").order("day").limit(200);
  if (error) {
    if (missingTable(error)) return { available: false, items: [] as Item[] };
    throw new Error(error.message);
  }
  return { available: true, items: (data as unknown as Item[]).map((i) => ({ ...i, day: dayText(i.day) })) };
}
const dayText = (d: unknown) => (d instanceof Date ? d.toISOString() : String(d)).slice(0, 10);

const uuid = z.string().uuid().nullable();
export const itemSchema = z.object({
  day: z.string().date(), theme: z.string().trim().min(3).max(160),
  objective: z.enum(Object.keys(OBJECTIVES) as [keyof typeof OBJECTIVES]), segment: z.string().max(160).nullable(),
  channel: z.string().trim().min(1).max(60), product_id: uuid, calendar_event_id: uuid, owner_id: uuid,
});

export async function createItem(db: SupabaseClient, ws: string, userId: string, input: unknown) {
  const parsed = itemSchema.safeParse(input);
  if (!parsed.success) return { error: "Informe data, tema (3+ letras), objetivo e canal." };
  const { data, error } = await db.from("editorial_items").insert({ ...parsed.data, workspace_id: ws, created_by: userId })
    .select("id").single();
  if (error) return { error: missingTable(error) ? UNAVAILABLE : "Não foi possível salvar o item." };
  return { id: (data as { id: string }).id };
}

export async function cancelItem(db: SupabaseClient, ws: string, id: string) {
  const { data } = await db.from("editorial_items").update({ status: "cancelled" }).eq("workspace_id", ws).eq("id", id)
    .neq("status", "cancelled").select("id");
  return data?.length ? { ok: true as const } : { error: "Item não encontrado." };
}

/** Cria o briefing do estúdio a partir do item. Repetir devolve o mesmo briefing. */
export async function briefFromItem(db: SupabaseClient, ws: string, id: string) {
  const { data } = await db.from("editorial_items").select(COLS).eq("workspace_id", ws).eq("id", id).maybeSingle();
  const item = data as Item | null;
  if (!item || item.status === "cancelled") return { error: "Item não encontrado." };
  if (item.brief_id) return { briefId: item.brief_id };
  const audience = item.segment || (await loadBrand(db, ws)).brand?.audience?.slice(0, 300);
  if (!audience) return { error: "Informe o segmento do item ou a audiência no perfil de marca antes de criar o briefing." };
  let occasion: string | null = null;
  if (item.calendar_event_id) {
    const ev = await db.from("calendar_events").select("name").eq("workspace_id", ws).eq("id", item.calendar_event_id).maybeSingle();
    occasion = (ev.data as { name: string } | null)?.name.slice(0, 120) ?? null;
  }
  const made = await db.from("creative_briefs").insert({
    workspace_id: ws, name: item.theme, objective: OBJECTIVES[item.objective], audience,
    channel: item.channel, product_id: item.product_id, occasion,
  }).select("id").single();
  if (made.error) return { error: "Não foi possível criar o briefing." };
  const briefId = (made.data as { id: string }).id;
  const claimed = await db.from("editorial_items").update({ brief_id: briefId, status: "briefed" })
    .eq("workspace_id", ws).eq("id", id).is("brief_id", null).select("id");
  if (claimed.data?.length) return { briefId };
  // Outra pessoa criou ao mesmo tempo: fica o dela.
  await db.from("creative_briefs").delete().eq("workspace_id", ws).eq("id", briefId);
  return briefFromItem(db, ws, id);
}
