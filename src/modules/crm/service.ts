import type { SupabaseClient } from "@supabase/supabase-js";
import { queueConversion } from "@/modules/ads/conversions";
import { stopEnrollments } from "@/modules/cadence/service";
import { stopSequences } from "@/modules/whatsapp/sequences";
import { stageByDefaultName } from "./stages";
import type { Origin, Signal } from "./types";

/**
 * Contrato compartilhado do CRM. Aceita cliente do usuário (RLS) ou admin;
 * workspaceId deve ter sido resolvido no servidor.
 */
const unique = (code?: string) => code === "23505";

export async function upsertCompany(db: SupabaseClient, workspaceId: string,
  input: { name: string; document?: string | null; domain?: string | null; city?: string; state?: string }) {
  const name = input.name.trim();
  const document = input.document?.replace(/\D/g, "") || null;
  const domain = input.domain?.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0] || null;
  const find = async () => {
    // Só funde por documento ou domínio. Nome parecido nunca funde empresas.
    for (const [col, val] of [["document", document], ["domain", domain]] as const) {
      if (!val) continue;
      const { data } = await db.from("companies").select("id").eq("workspace_id", workspaceId).eq(col, val).maybeSingle();
      if (data) return data.id as string;
    }
    if (!document && !domain) {
      const { data } = await db.from("companies").select("id").eq("workspace_id", workspaceId)
        .ilike("name", name.replace(/[\\%_]/g, "\\$&")).is("document", null).is("domain", null).limit(1);
      if (data?.length) return data[0].id as string;
    }
    return null;
  };
  const existing = await find();
  if (existing) return { id: existing, created: false };
  const { data, error } = await db.from("companies")
    .insert({ workspace_id: workspaceId, name, document, domain, city: input.city, state: input.state })
    .select("id").single();
  if (error) {
    const raced = unique(error.code) ? await find() : null;
    if (raced) return { id: raced, created: false };
    throw new Error(error.message);
  }
  return { id: data.id as string, created: true };
}

export async function upsertContact(db: SupabaseClient, workspaceId: string,
  input: { name: string; phone?: string | null; email?: string | null; companyId?: string | null; source: string }) {
  const find = async () => input.phone
    ? (await db.from("contacts").select("id, company_id").eq("workspace_id", workspaceId).eq("phone", input.phone).maybeSingle()).data
    : null;
  const existing = await find();
  if (existing) return { id: existing.id as string, created: false };
  const { data, error } = await db.from("contacts").insert({
    workspace_id: workspaceId, name: input.name, phone: input.phone ?? null, email: input.email ?? null,
    company_id: input.companyId ?? null, source: input.source,
  }).select("id").single();
  if (error) {
    const raced = unique(error.code) ? await find() : null;
    if (raced) return { id: raced.id as string, created: false };
    throw new Error(error.message);
  }
  return { id: data.id as string, created: true };
}

export async function isProtected(db: SupabaseClient, workspaceId: string, companyId: string) {
  const { data, error } = await db.rpc("is_company_protected", { ws: workspaceId, company: companyId });
  if (error) throw new Error(error.message);
  return data === true;
}

export async function ensureStages(db: SupabaseClient, workspaceId: string) {
  // "*": a chave estável (0061) vem quando existe.
  const { data, error } = await db.from("funnel_stages").select("*").eq("workspace_id", workspaceId).order("position");
  if (error) throw new Error(error.message);
  return data as { id: string; name: string; kind: string; position: number; key?: string | null }[];
}

export type NewOpportunity = {
  title: string; signal: Signal; signalReason: string; signalQuality?: "low" | "medium" | "high";
  companyId?: string | null; contactId?: string | null; eventId?: string | null;
  origin?: Origin; desiredDelivery?: string | null; approachBy?: string | null; dedupeKey?: string;
  /** true quando o próprio cliente procurou: conta protegida entra para triagem. */
  inbound?: boolean;
};

/** Retorna blocked=true (sem criar) para prospecção de conta protegida. */
export async function createOpportunity(db: SupabaseClient, workspaceId: string, o: NewOpportunity):
  Promise<{ id: string; created: boolean; blocked?: false } | { blocked: true }> {
  const protectedAccount = o.companyId ? await isProtected(db, workspaceId, o.companyId) : false;
  if (protectedAccount && !o.inbound) return { blocked: true };
  const findByKey = async () => o.dedupeKey
    ? (await db.from("opportunities").select("id").eq("workspace_id", workspaceId).eq("dedupe_key", o.dedupeKey).maybeSingle()).data
    : null;
  const existing = await findByKey();
  if (existing) return { id: existing.id as string, created: false };
  const stages = await ensureStages(db, workspaceId);
  if (!stages.length) throw new Error("Funil sem etapas configuradas.");
  const origin = o.origin ?? { channel: "unknown" };
  const { data, error } = await db.from("opportunities").insert({
    workspace_id: workspaceId, stage_id: stages[0].id, title: o.title, signal: o.signal,
    signal_reason: o.signalReason, signal_quality: o.signalQuality ?? "medium",
    company_id: o.companyId ?? null, contact_id: o.contactId ?? null, event_id: o.eventId ?? null,
    first_origin: origin, attributed_origin: origin, desired_delivery: o.desiredDelivery ?? null,
    approach_by: o.approachBy ?? null, dedupe_key: o.dedupeKey ?? null, needs_triage: protectedAccount,
    // Quem nos procurou entra no prazo de primeiro atendimento.
    ...(o.inbound ? { inbound_at: new Date().toISOString() } : {}),
  }).select("id").single();
  if (error) {
    const raced = unique(error.code) ? await findByKey() : null;
    if (raced) return { id: raced.id as string, created: false };
    throw new Error(error.message);
  }
  return { id: data.id as string, created: true };
}

/**
 * Muda de etapa. admin é obrigatório para registrar conversões e encerrar
 * sequências (tabelas de escrita restrita ao servidor).
 * fromStageId: só move se a oportunidade ainda estiver nessa etapa; devolve false se não.
 */
export async function moveStage(db: SupabaseClient, admin: SupabaseClient, workspaceId: string,
  opportunityId: string, stageName: string, lossReason?: string, fromStageId?: string): Promise<boolean> {
  const stages = await ensureStages(db, workspaceId);
  const stage = stages.find((s) => s.name === stageName);
  if (!stage) throw new Error("Etapa inexistente.");
  if (stage.kind === "lost" && !lossReason?.trim()) throw new Error("Informe o motivo da perda.");
  const { data: current, error: readError } = await db.from("opportunities")
    .select("qualified_at, won_at").eq("workspace_id", workspaceId).eq("id", opportunityId).single();
  if (readError) throw new Error(readError.message);
  const now = new Date().toISOString();
  const patch: Record<string, unknown> = { stage_id: stage.id, loss_reason: stage.kind === "lost" ? lossReason : null };
  const qualifies = stage.id === stageByDefaultName(stages, "Qualificada")?.id && !current.qualified_at;
  const wins = stage.kind === "won" && !current.won_at;
  if (qualifies) patch.qualified_at = now;
  if (wins) patch.won_at = now;
  let update = db.from("opportunities").update(patch).eq("workspace_id", workspaceId).eq("id", opportunityId);
  if (fromStageId) update = update.eq("stage_id", fromStageId);
  const { error, data } = await update.select("id");
  if (error) throw new Error(error.message);
  if (!data?.length && fromStageId) return false; // mudou de etapa nesse meio-tempo
  if (!data?.length) throw new Error("Sem permissão para alterar a oportunidade.");
  await db.from("activities").insert({ workspace_id: workspaceId, opportunity_id: opportunityId, kind: "stage", body: stage.name });
  if (qualifies) await queueConversion(admin, { workspaceId, opportunityId, kind: "qualified_quote" });
  if (wins) await queueConversion(admin, { workspaceId, opportunityId, kind: "sale_won" });
  if (stage.kind === "won" || stage.kind === "lost") {
    await stopSequences(admin, workspaceId, { opportunityId }, stage.kind);
    await stopEnrollments(admin, workspaceId, { opportunityId }, stage.kind);
  }
  return true;
}

/**
 * Avanço automático do funil (orçamento criado, proposta enviada). Só para frente e entre
 * etapas em andamento: não reabre ganho/perda, não mexe em triagem nem em conta protegida.
 * Nunca lança: quem chama já gravou o que o usuário pediu.
 */
export async function advanceStage(db: SupabaseClient, admin: SupabaseClient, workspaceId: string,
  opportunityId: string, stageName: string): Promise<boolean> {
  try {
    const stages = await ensureStages(db, workspaceId);
    const target = stageByDefaultName(stages, stageName);
    if (target?.kind !== "open") return false; // etapa renomeada, removida ou de outro tipo
    const { data: opp, error } = await db.from("opportunities").select("stage_id,needs_triage,company_id")
      .eq("workspace_id", workspaceId).eq("id", opportunityId).single();
    if (error) throw new Error(error.message);
    const current = stages.find((s) => s.id === opp.stage_id);
    if (current?.kind !== "open" || current.position >= target.position || opp.needs_triage) return false;
    if (opp.company_id && await isProtected(db, workspaceId, opp.company_id)) return false;
    return await moveStage(db, admin, workspaceId, opportunityId, target.name, undefined, current.id);
  } catch (e) {
    console.error("avanço do funil", stageName, opportunityId, e instanceof Error ? e.message : e);
    return false;
  }
}
