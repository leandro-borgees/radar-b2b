/**
 * Data e destino confirmados por uma pessoa: atualizam a oportunidade e o rascunho, com histórico.
 * Proposta publicada ou aceita nunca é alterada aqui: vira tarefa de revisão. A previsão de entrega
 * (nossa promessa) não é mudada pelo pedido do cliente.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { date } from "@/lib/format";
import { missingColumn } from "@/modules/meetings/confirmed";

const must = <T>(r: { data: T; error: { message: string; code?: string } | null }): T => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};
const day = (v: unknown) => (v ? (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10) : null);

export type Applied = { changes: string[]; draftsUpdated: number; reviewTasks: number };

export async function applyCorrection(db: SupabaseClient, ws: string, opportunityId: string,
  o: { neededBy?: string | null; destination?: string | null }): Promise<Applied> {
  const out: Applied = { changes: [], draftsUpdated: 0, reviewTasks: 0 };
  const neededBy = o.neededBy && /^\d{4}-\d{2}-\d{2}$/.test(o.neededBy) && !Number.isNaN(Date.parse(o.neededBy)) ? o.neededBy : null;
  const destination = o.destination?.trim().slice(0, 300) || null;
  if (o.neededBy && !neededBy) throw new Error("Data necessária inválida.");
  const opp = must(await db.from("opportunities").select("*").eq("workspace_id", ws).eq("id", opportunityId).maybeSingle()) as
    { desired_delivery: unknown; delivery_destination?: string | null; owner_id: string | null } | null;
  if (!opp) throw new Error("Oportunidade não encontrada.");
  const before = day(opp.desired_delivery);
  const newDate = neededBy && neededBy !== before ? neededBy : null;
  let newPlace = destination && destination !== (opp.delivery_destination ?? null) ? destination : null;
  if (newPlace && opp.delivery_destination === undefined) {
    // Sem a coluna (0061), o histórico diz se já foi registrado.
    const known = must(await db.from("activities").select("body").eq("workspace_id", ws).eq("opportunity_id", opportunityId)
      .eq("kind", "correction").limit(100)) as { body: string | null }[];
    if (known.some((a) => a.body?.includes(`→ ${newPlace}`))) newPlace = null;
  }
  if (newDate) out.changes.push(`Entrega desejada: ${before ? date(before) : "não informada"} → ${date(newDate)}`);
  if (newPlace) out.changes.push(`Destino: ${opp.delivery_destination ?? "não registrado"} → ${newPlace}`);
  if (!out.changes.length) return out;

  // Cotações antes da oportunidade: se algo falhar aqui, repetir ainda enxerga a mudança e completa.
  const quotes = must(await db.from("quotes").select("id,number").eq("workspace_id", ws).eq("opportunity_id", opportunityId)) as
    { id: string; number: number | null }[];
  for (const quote of quotes) {
    const versions = must(await db.from("quote_versions").select("id,version,status,delivery_estimate,margin_approved_by").eq("workspace_id", ws)
      .eq("quote_id", quote.id).order("version", { ascending: false })) as
      { id: string; version: number; status: string; delivery_estimate: unknown; margin_approved_by: string | null }[];
    const latest = versions[0];
    if (!latest) continue;
    const review: typeof versions = [];
    if (latest.status === "draft") {
      // Margem já aprovada pela gestão: nem o rascunho muda sozinho.
      if (latest.margin_approved_by) review.push(latest);
      else {
        if (newDate) must(await db.from("quote_version_costs").update({ needed_by: newDate }).eq("workspace_id", ws).eq("quote_version_id", latest.id));
        // Frete e prazo precisam ser conferidos de novo antes de publicar.
        must(await db.from("quote_versions").update({ needs_margin_approval: true }).eq("workspace_id", ws).eq("id", latest.id).eq("status", "draft"));
        out.draftsUpdated++;
      }
    }
    // Aceita ou com link no ar (mesmo havendo rascunho mais novo): só a tarefa.
    const sent = versions.find((v) => v.status === "approved") ?? versions.find((v) => v.status === "published");
    if (sent) review.push(sent);
    for (const v of review) {
      const late = newDate && day(v.delivery_estimate) && day(v.delivery_estimate)! > newDate;
      const task = await db.from("tasks").insert({
        workspace_id: ws, opportunity_id: opportunityId, assignee_id: opp.owner_id, due_at: new Date().toISOString(),
        dedupe_key: `correction:${v.id}:${newDate ?? ""}:${newPlace ?? ""}`.slice(0, 300),
        title: `Cliente corrigiu prazo ou destino: revisar a proposta ${quote.number ?? ""} (versão ${v.version} mantida)${late ? "; previsão passa da nova data" : ""}`.slice(0, 200),
      });
      if (task.error && task.error.code !== "23505") throw new Error(task.error.message);
      if (!task.error) out.reviewTasks++;
    }
  }

  const set = async (values: Record<string, unknown>) => {
    const r = await db.from("opportunities").update(values).eq("workspace_id", ws).eq("id", opportunityId).select("id");
    // Sem a 0061 não há coluna de destino: fica só o histórico.
    if (r.error && !(missingColumn(r.error) && "delivery_destination" in values)) throw new Error(r.error.message);
    if (!r.error && !(r.data as unknown[] | null)?.length) throw new Error("Sem permissão para alterar a oportunidade.");
  };
  if (newDate) await set({ desired_delivery: newDate });
  if (newPlace) await set({ delivery_destination: newPlace });
  must(await db.from("activities").insert({ workspace_id: ws, opportunity_id: opportunityId, kind: "correction",
    body: `${out.changes.join("; ")}.${out.reviewTasks ? " Proposta já enviada, aceita ou com margem aprovada não foi alterada." : ""}` }));
  return out;
}

export const appliedText = (a: Applied) => [
  a.changes.length ? `Oportunidade atualizada (${a.changes.join("; ")}).` : "",
  a.draftsUpdated ? "Rascunho de cotação marcado para nova revisão." : "",
  a.reviewTasks ? "Proposta enviada não foi alterada: há tarefa para revisá-la." : "",
].filter(Boolean).join(" ");
