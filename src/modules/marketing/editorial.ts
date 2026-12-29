/** Calendário editorial. A data comemorativa vem do calendário (módulo seasonal); o briefing é o do estúdio. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { missingTable } from "@/modules/reports/sales";
import { loadBrand, UNAVAILABLE } from "./brand";

export const OBJECTIVES = {
  awareness: "Reconhecimento", capture: "Captação", conversion: "Conversão", repurchase: "Recompra",
} as const;

export type Item = {
  id: string; day: string; theme: string; objective: keyof typeof OBJECTIVES; segment: string | null; channel: string;
  product_id: string | null; calendar_event_id: string | null; owner_id: string | null; brief_id: string | null; status: string;
  /** Só nas sugestões do diretor (migração 0058). */
  source_key?: string | null;
};
const COLS = "id,day,theme,objective,segment,channel,product_id,calendar_event_id,owner_id,brief_id,status";

export async function loadItems(db: SupabaseClient, ws: string, from: string) {
  // select("*"): source_key só existe com a 0058.
  const query = () => db.from("editorial_items").select("*").eq("workspace_id", ws).order("day").limit(200);
  const { data, error } = await query().gte("day", from).neq("status", "cancelled");
  if (error) {
    if (missingTable(error)) return { available: false, items: [] as Item[] };
    throw new Error(error.message);
  }
  // Sugestão sem decisão não some quando a data sugerida passa.
  const pending = await query().lt("day", from).eq("status", "suggested");
  if (pending.error) throw new Error(pending.error.message);
  return { available: true, items: ([...pending.data, ...data] as Item[]).map((i) => ({ ...i, day: dayText(i.day) })) };
}
const dayText = (d: unknown) => (d instanceof Date ? d.toISOString() : String(d)).slice(0, 10);

const uuid = z.string().uuid().nullable();
const OWNERS = ["owner", "commercial_manager", "media", "sales"];
async function isMember(db: SupabaseClient, ws: string, userId: string) {
  const { data } = await db.from("memberships").select("role").eq("workspace_id", ws).eq("user_id", userId)
    .is("revoked_at", null).maybeSingle();
  return OWNERS.includes((data as { role: string } | null)?.role ?? "");
}
const NOT_MEMBER = "O responsável precisa ser uma pessoa ativa da equipe.";
export const itemSchema = z.object({
  day: z.string().date(), theme: z.string().trim().min(3).max(160),
  objective: z.enum(Object.keys(OBJECTIVES) as [keyof typeof OBJECTIVES]), segment: z.string().max(160).nullable(),
  channel: z.string().trim().min(1).max(60), product_id: uuid, calendar_event_id: uuid, owner_id: uuid,
});

export async function createItem(db: SupabaseClient, ws: string, userId: string, input: unknown) {
  const parsed = itemSchema.safeParse(input);
  if (!parsed.success) return { error: "Informe data, tema (3+ letras), objetivo e canal." };
  if (parsed.data.owner_id && !await isMember(db, ws, parsed.data.owner_id)) return { error: NOT_MEMBER };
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
  if (item.status === "suggested") return { error: "Aceite a sugestão antes de criar o briefing." };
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

export async function setOwner(db: SupabaseClient, ws: string, id: string, ownerId: string | null) {
  if (ownerId && !await isMember(db, ws, ownerId)) return { error: NOT_MEMBER };
  const { data } = await db.from("editorial_items").update({ owner_id: ownerId }).eq("workspace_id", ws).eq("id", id)
    .neq("status", "cancelled").select("id");
  return data?.length ? { ok: true as const } : { error: "Item não encontrado." };
}

/** Sugestão vira item planejado; o canal é escolhido por quem aceita. Nada é publicado. */
export async function acceptSuggestion(db: SupabaseClient, ws: string, id: string, channel: string, ownerId: string | null, date: string) {
  const name = channel.trim().slice(0, 60);
  if (!name) return { error: "Informe o canal." };
  if (!z.string().date().safeParse(date).success) return { error: "Informe a data." };
  if (ownerId && !await isMember(db, ws, ownerId)) return { error: NOT_MEMBER };
  const { data } = await db.from("editorial_items").update({ status: "planned", channel: name, owner_id: ownerId, day: date })
    .eq("workspace_id", ws).eq("id", id).eq("status", "suggested").select("id");
  return data?.length ? { ok: true as const } : { error: "Sugestão não encontrada." };
}

const plusDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * Necessidades detectadas pelo diretor viram sugestões no calendário. A chave é estável, então repetir não
 * duplica e sugestão descartada não volta. Só dados do próprio cadastro; nome de cliente nunca é copiado.
 * Sem a 0040 ou a 0058 não grava nada.
 */
export async function suggestEditorial(db: SupabaseClient, ws: string, day: string, needs: { goalAtRisk: boolean }) {
  type Suggestion = { source_key: string; day: string; theme: string; objective: keyof typeof OBJECTIVES; segment: string | null; calendar_event_id: string | null };
  const list: Suggestion[] = [];
  const events = await db.from("calendar_events").select("id,name,starts_on,lead_days").eq("workspace_id", ws).eq("active", true)
    .gte("starts_on", day).order("starts_on").limit(100);
  if (events.error) throw new Error(events.error.message);
  const due = (events.data as { id: string; name: string; starts_on: string | Date; lead_days: number }[])
    .map((e) => ({ ...e, on: dayText(e.starts_on) })).filter((e) => plusDays(e.on, -e.lead_days) <= day);
  if (due.length) {
    // Evento que já tem item (inclusive cancelado) não ganha outro.
    const taken = await db.from("editorial_items").select("calendar_event_id").eq("workspace_id", ws)
      .in("calendar_event_id", due.map((e) => e.id));
    if (taken.error) return missingTable(taken.error) ? 0 : Promise.reject(new Error(taken.error.message));
    const used = new Set((taken.data as { calendar_event_id: string }[]).map((t) => t.calendar_event_id));
    for (const e of due.filter((x) => !used.has(x.id)).slice(0, 5)) {
      list.push({ source_key: `event:${e.id}`, day, theme: `Campanha para ${e.name}`.slice(0, 160), objective: "capture", segment: null, calendar_event_id: e.id });
    }
  }
  const month = day.slice(0, 7);
  const retention = await db.from("retention_actions").select("id").eq("workspace_id", ws).eq("status", "open").lte("due_on", day).limit(1);
  if (retention.error) throw new Error(retention.error.message);
  if (retention.data.length) {
    list.push({ source_key: `repurchase:${month}`, day: plusDays(day, 2), theme: "Conteúdo de recompra para quem já comprou", objective: "repurchase", segment: "Clientes atuais", calendar_event_id: null });
  }
  if (needs.goalAtRisk) {
    list.push({ source_key: `goal:${month}`, day: plusDays(day, 2), theme: "Chamada para pedir orçamento", objective: "conversion", segment: null, calendar_event_id: null });
  }
  if (!list.length) return 0;
  const { data, error } = await db.from("editorial_items")
    .upsert(list.map((s) => ({ ...s, workspace_id: ws, channel: "a definir", status: "suggested" })),
      { onConflict: "workspace_id,source_key", ignoreDuplicates: true }).select("id");
  if (error) {
    // Sem a 0040 (tabela) ou a 0058 (coluna source_key).
    if (missingTable(error) || /source_key/.test(error.message)) return 0;
    throw new Error(error.message);
  }
  return data?.length ?? 0;
}
