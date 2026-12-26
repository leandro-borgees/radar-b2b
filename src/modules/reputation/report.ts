/** Relatórios de feedback por produto e para marketing. Só agregados; texto e autor não saem daqui. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { chunks, fetchAll } from "@/modules/reports/fetch";
import { missingTable } from "@/modules/seasonal/due";
import { CATEGORIES, SENTIMENT, type Category } from "./rules";

type Row = { rating: number | null; product_id: string | null; category: Category; sentiment: keyof typeof SENTIMENT };
export type Line = {
  productId: string | null; product: string; total: number; rated: number; average: number | null;
  sentiment: Record<keyof typeof SENTIMENT, number>; categories: { category: Category; count: number }[];
};

const line = (productId: string | null, product: string, rows: Row[]): Line => {
  const rated = rows.flatMap((r) => r.rating ?? []);
  return {
    productId, product, total: rows.length, rated: rated.length,
    average: rated.length ? Math.round((rated.reduce((a, b) => a + b, 0) / rated.length) * 10) / 10 : null,
    sentiment: Object.fromEntries(Object.keys(SENTIMENT).map((s) => [s, rows.filter((r) => r.sentiment === s).length])) as Line["sentiment"],
    categories: (Object.keys(CATEGORIES) as Category[]).map((category) => ({ category, count: rows.filter((r) => r.category === category).length }))
      .filter((c) => c.count).sort((a, b) => b.count - a.count),
  };
};

/** `since` = data inicial (AAAA-MM-DD) do recebimento. null = sem a migração do feedback. */
export async function feedbackReport(db: SupabaseClient, ws: string, since: string) {
  const probe = await db.from("feedback_items").select("id").eq("workspace_id", ws).limit(1);
  if (probe.error) {
    if (missingTable(probe.error)) return null;
    throw new Error(probe.error.message);
  }
  const rows = await fetchAll<Row>((a, b) => db.from("feedback_items").select("id,rating,product_id,category,sentiment")
    .eq("workspace_id", ws).gte("received_on", since).neq("status", "removed").order("id").range(a, b));
  const ids = [...new Set(rows.flatMap((r) => r.product_id ?? []))];
  const names = new Map<string, string>();
  for (const part of chunks(ids)) {
    const found = await db.from("products").select("id,name").eq("workspace_id", ws).in("id", part);
    if (found.error) throw new Error(found.error.message);
    for (const p of found.data as { id: string; name: string }[]) names.set(p.id, p.name);
  }
  const products = [...ids.map((id) => line(id, names.get(id) ?? "Produto removido", rows.filter((r) => r.product_id === id))),
    ...(rows.some((r) => !r.product_id) ? [line(null, "Sem produto vinculado", rows.filter((r) => !r.product_id))] : [])]
    .sort((a, b) => Number(a.productId === null) - Number(b.productId === null) || b.total - a.total);
  const by = (sentiments: string[]) => line(null, "", rows.filter((r) => sentiments.includes(r.sentiment))).categories;
  return { total: rows.length, products, marketing: { strengths: by(["positive"]), complaints: by(["negative", "mixed"]) } };
}
