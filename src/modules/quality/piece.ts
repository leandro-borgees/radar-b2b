/** Conferência das peças do estúdio antes de exportar, agendar ou registrar a publicação. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadBrief, loadFacts, type AssetRow } from "@/modules/studio/service";
import { preflightContent, type Reviewer } from "./preflight";

export async function preflightPiece(db: SupabaseClient, ws: string, a: AssetRow, review?: Reviewer) {
  // Imagem e vídeo não têm texto verificável por aqui: nunca viram "aprovado".
  if (!a.body || ["image", "video", "mockup"].includes(a.kind)) return { allowed: true, reason: "", note: "Arquivo não conferido pelo fiscal." };
  const brief = a.brief_id ? await loadBrief(db, ws, a.brief_id) : null;
  const facts = await loadFacts(db, ws, brief?.product_id ?? null);
  return preflightContent(db, ws, {
    channel: "piece", subjectId: a.id, text: a.body, review,
    backing: { amounts: facts?.priceTiers.map((t) => t.unit_price_cents) ?? [], texts: facts?.leadDays.map((d) => `${d} dias`) ?? [] },
  });
}
