/** Recalcula o score das oportunidades em andamento. Sem relacionamentos embutidos (testável em PGlite). */
import type { SupabaseClient } from "@supabase/supabase-js";
import { today } from "@/lib/format";
import { contactBlock } from "@/modules/cadence/eligibility";
import { isProtected } from "@/modules/crm/service";
import { chunks, fetchAll } from "@/modules/reports/fetch";
import { loadSuppressions } from "@/modules/cadence/context";
import { computeScore, type ScoreContact, type ScoreSettings } from "./score";

export const SCORE_STALE_DAYS = 7;

type Opp = {
  id: string; company_id: string | null; contact_id: string | null; event_id: string | null; stage_id: string;
  signal: string; signal_quality: string; desired_delivery: string | null; viability_note: string | null;
  estimated_value_cents: number | null; needs_triage: boolean;
};
type Contact = ScoreContact & { id: string; company_id: string | null };
type Company = { id: string; segment: string | null; city: string | null; state: string | null; zone: string | null; neighborhood: string | null; enrichment_status: string | null };

const day = (d: string | null) => d?.slice(0, 10) ?? null;

export async function recalculate(db: SupabaseClient, workspaceId: string, o: { opportunityId?: string; now?: Date } = {}) {
  const now = o.now ?? new Date();
  const read = <T>(table: string, cols: string, by = "id") =>
    fetchAll<T>((a, b) => db.from(table).select(cols).eq("workspace_id", workspaceId).order(by).range(a, b));
  const some = async <T>(table: string, cols: string, column: string, ids: string[]) => {
    const out: T[] = [];
    for (const part of chunks([...new Set(ids)])) {
      out.push(...await fetchAll<T>((a, b) => db.from(table).select(cols).eq("workspace_id", workspaceId).in(column, part).order("id").range(a, b)));
    }
    return out;
  };
  const ws = await db.from("workspaces").select("timezone,commercial_rules").eq("id", workspaceId).single();
  if (ws.error) throw new Error(ws.error.message);
  const settings = await db.from("radar_settings").select("score_weights,segments,regions,priority_zones,target_ticket_cents")
    .eq("workspace_id", workspaceId).maybeSingle();
  if (settings.error) throw new Error(settings.error.message);

  const open = new Set((await read<{ id: string; kind: string }>("funnel_stages", "id,kind")).filter((s) => s.kind === "open").map((s) => s.id));
  const cols = "id,company_id,contact_id,event_id,stage_id,signal,signal_quality,desired_delivery,viability_note,estimated_value_cents,needs_triage";
  const opps = (o.opportunityId
    ? await some<Opp>("opportunities", cols, "id", [o.opportunityId])
    : await read<Opp>("opportunities", cols)).filter((x) => open.has(x.stage_id));
  if (!opps.length) return 0;

  const companyIds = opps.flatMap((x) => x.company_id ?? []);
  const contactCols = "id,company_id,email,phone,whatsapp_permission,status,kind,validation_level";
  const [companies, byCompany, direct, events, suppressions] = await Promise.all([
    some<Company>("companies", "id,segment,city,state,zone,neighborhood,enrichment_status", "id", companyIds),
    some<Contact>("contacts", contactCols, "company_id", companyIds),
    some<Contact>("contacts", contactCols, "id", opps.flatMap((x) => x.contact_id ?? [])),
    some<{ id: string; starts_on: string | null }>("events", "id,starts_on", "id", opps.flatMap((x) => x.event_id ?? [])),
    loadSuppressions(db, workspaceId),
  ]);
  const protectedIds = new Map<string, boolean>();
  for (const part of chunks([...new Set(companyIds)], 20)) {
    await Promise.all(part.map(async (id) => protectedIds.set(id, await isProtected(db, workspaceId, id))));
  }

  const save = async (x: Opp) => {
    const company = companies.find((c) => c.id === x.company_id);
    const primary = direct.find((c) => c.id === x.contact_id);
    const all = [...new Map([...(primary ? [primary] : []), ...byCompany.filter((c) => x.company_id && c.company_id === x.company_id)]
      .map((c) => [c.id, c])).values()];
    const allowed = all.filter((c) => !contactBlock(c, suppressions));
    const blocks: string[] = [];
    if (x.needs_triage) blocks.push("Aguardando triagem da carteira");
    if (x.company_id && protectedIds.get(x.company_id)) blocks.push("Conta em carteira protegida");
    const primaryBlock = primary && contactBlock(primary, suppressions);
    if (primaryBlock) blocks.push(primaryBlock);
    else if (all.length && !allowed.length) blocks.push("Todos os contatos estão descadastrados ou suprimidos");

    const r = computeScore({
      signal: x.signal, signalQuality: x.signal_quality, segment: company?.segment ?? null, city: company?.city ?? null,
      state: company?.state ?? null, zone: company?.zone ?? null, neighborhood: company?.neighborhood ?? null,
      enrichmentStatus: company?.enrichment_status ?? null, desiredDelivery: day(x.desired_delivery),
      eventStart: day(events.find((e) => e.id === x.event_id)?.starts_on ?? null), viabilityNote: x.viability_note,
      estimatedValueCents: x.estimated_value_cents == null ? null : Number(x.estimated_value_cents), contacts: allowed, blocks,
    }, (settings.data ?? {}) as ScoreSettings, ws.data.commercial_rules ?? {}, today(ws.data.timezone, now));

    const saved = await db.from("opportunities").update({
      score: r.score, score_class: r.scoreClass, score_coverage: r.coverage,
      score_detail: { lines: r.lines, blocks: r.blocks }, scored_at: now.toISOString(),
    }).eq("workspace_id", workspaceId).eq("id", x.id);
    if (saved.error) throw new Error(saved.error.message);
  };
  for (const part of chunks(opps, 20)) await Promise.all(part.map(save));
  return opps.length;
}

/** Depois de uma mudança do operador: atualiza bloqueios na hora. Falha aqui não desfaz a ação. */
export async function rescore(db: SupabaseClient, workspaceId: string, opportunityIds: string[]) {
  for (const opportunityId of opportunityIds) {
    try {
      await recalculate(db, workspaceId, { opportunityId });
    } catch (e) {
      console.error("score", opportunityId, e instanceof Error ? e.message : e);
    }
  }
}
