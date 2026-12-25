/** Persistência dos sinais. workspaceId sempre resolvido no servidor. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { today } from "@/lib/format";
import { createOpportunity, upsertCompany } from "@/modules/crm/service";
import { approachBy } from "@/modules/radar/deadline";
import { loadCandidates } from "@/modules/radar/ingest";
import { matchCompany } from "@/modules/radar/match";
import { dedupe, occasionDate, quality, reason, toOpportunity, type Candidate, type Kind } from "./signal";

/** Sinal já conhecido (inclusive descartado) não é alterado. Devolve quantos são novos. */
export async function saveSignals(db: SupabaseClient, workspaceId: string, list: Candidate[]) {
  const rows = dedupe(list).map((c) => ({
    workspace_id: workspaceId, kind: c.kind, company_name: c.companyName, description: c.description,
    occurs_on: c.occursOn, city: c.city, source_name: c.sourceName, source_url: c.sourceUrl,
    evidence: c.evidence, score: c.score, dedupe_key: c.key,
  }));
  if (!rows.length) return 0;
  const { data, error } = await db.from("signals")
    .upsert(rows, { onConflict: "workspace_id,dedupe_key", ignoreDuplicates: true }).select("id");
  if (error) throw new Error(error.message);
  return data.length;
}

/** Como resolver uma empresa parecida: usar a cadastrada ou criar outra. */
export type Choice = { companyId: string } | "new" | null;
export type Accepted =
  | { status: "accepted"; opportunityId: string }
  | { status: "review"; candidateId: string }
  | { status: "blocked" }
  | { status: "gone" };

async function insertCompany(db: SupabaseClient, workspaceId: string, name: string, city: string | null) {
  const { data, error } = await db.from("companies").insert({ workspace_id: workspaceId, name, city }).select("id").single();
  if (error) throw new Error(error.message);
  return data.id as string;
}

export async function acceptSignal(db: SupabaseClient, workspace: { id: string; timezone: string; commercial_rules: Record<string, unknown> },
  ownerId: string, id: string, choice: Choice = null): Promise<Accepted> {
  const workspaceId = workspace.id;
  const { data: s, error } = await db.from("signals")
    .select("id,kind,company_id,company_name,description,occurs_on,city,source_name,source_url,evidence,score")
    .eq("workspace_id", workspaceId).eq("id", id).eq("status", "new").maybeSingle();
  if (error) throw new Error(error.message);
  if (!s) return { status: "gone" };

  let companyId = s.company_id as string | null;
  if (!companyId) {
    if (choice === "new") companyId = await insertCompany(db, workspaceId, s.company_name, s.city);
    else if (choice) companyId = choice.companyId; // a chave estrangeira garante que é deste workspace
    else {
      const candidates = await loadCandidates({ db, workspaceId, timezone: "", rules: {} });
      const match = matchCompany({ company: s.company_name }, candidates);
      if (match.kind === "review") return { status: "review", candidateId: match.candidateId };
      companyId = match.kind === "match" ? match.id
        : (await upsertCompany(db, workspaceId, { name: s.company_name, city: s.city ?? undefined })).id;
    }
    // Grava já: se a oportunidade falhar, tentar de novo não cria outra empresa.
    const link = await db.from("signals").update({ company_id: companyId }).eq("workspace_id", workspaceId).eq("id", id);
    if (link.error) throw new Error(link.error.message);
  }

  const map = toOpportunity(s.kind as Kind);
  const result = await createOpportunity(db, workspaceId, {
    title: `${s.company_name}: ${s.description}`.slice(0, 200), companyId,
    signal: map.signal, inbound: map.inbound, origin: { channel: map.channel },
    signalReason: reason({ ...s, kind: s.kind as Kind }),
    signalQuality: quality(s.score, Boolean(s.source_url || s.evidence)),
    approachBy: approachBy({ eventStart: occasionDate(s.kind as Kind, s.occurs_on, today(workspace.timezone)), rules: workspace.commercial_rules }).date,
    dedupeKey: `signal:${s.id}`,
  });
  if (result.blocked) return { status: "blocked" };
  if (result.created) {
    const next = await db.from("opportunities").update({ next_action: "Pesquisar o contato e preparar a abordagem", owner_id: ownerId })
      .eq("workspace_id", workspaceId).eq("id", result.id);
    if (next.error) throw new Error(next.error.message);
  }
  const done = await db.from("signals").update({ status: "accepted", opportunity_id: result.id })
    .eq("workspace_id", workspaceId).eq("id", id).eq("status", "new").select("id");
  if (done.error) throw new Error(done.error.message);
  return done.data.length ? { status: "accepted", opportunityId: result.id } : { status: "gone" };
}

export async function dismissSignal(db: SupabaseClient, workspaceId: string, id: string) {
  const { data, error } = await db.from("signals").update({ status: "dismissed" })
    .eq("workspace_id", workspaceId).eq("id", id).eq("status", "new").select("id");
  if (error) throw new Error(error.message);
  return data.length > 0;
}
