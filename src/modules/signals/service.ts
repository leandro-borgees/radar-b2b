/** Persistência dos sinais. workspaceId sempre resolvido no servidor. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { today } from "@/lib/format";
import { createOpportunity, upsertCompany } from "@/modules/crm/service";
import { ambiguity, deadlines, expiresOn, findSimilar, priority, REVALIDATE_DAYS, type FactLevel, type Known, type Strategy } from "@/modules/intel/rules";
import { approachBy, daysBetween } from "@/modules/radar/deadline";
import { loadCandidates } from "@/modules/radar/ingest";
import { matchCompany } from "@/modules/radar/match";
import { dedupeKey, occasionDate, quality, reason, STATUSES, toOpportunity, type Candidate, type Kind, type Status } from "./signal";

const OPEN: Status[] = ["new", "needs_review"];

/** Candidato com os dados extras do radar; o que não se sabe fica nulo. */
export type NewSignal = Candidate & {
  companyDocument?: string | null; companyDomain?: string | null; publishedOn?: string | null;
  region?: string | null; zone?: string | null; confidence?: number | null;
  sourceId?: string | null; needsReview?: string | null;
};
type Entry = { at: string; by: string | null; action: string; note?: string };
const entry = (action: string, by: string | null, note?: string): Entry =>
  ({ at: new Date().toISOString(), by, action, ...(note ? { note } : {}) });

async function context(db: SupabaseClient, workspaceId: string) {
  const ws = await db.from("workspaces").select("timezone,commercial_rules").eq("id", workspaceId).single();
  if (ws.error) throw new Error(ws.error.message);
  const strategy = await db.from("radar_settings").select("regions,priority_zones").eq("workspace_id", workspaceId).maybeSingle();
  if (strategy.error) throw new Error(strategy.error.message);
  return { day: today(ws.data.timezone), rules: ws.data.commercial_rules as Record<string, unknown>, strategy: strategy.data as Strategy | null };
}

/** Sinal já conhecido (inclusive descartado) não é alterado. Parecido na mesma ocasião vai para revisão. */
export async function storeSignals(db: SupabaseClient, workspaceId: string, list: NewSignal[]) {
  const unique = [...new Map(list.map((c) => [dedupeKey(c), c] as const).reverse())].reverse();
  if (!unique.length) return { added: 0, review: 0, consolidated: 0 };
  const { day, rules, strategy } = await context(db, workspaceId);
  const found = await db.from("signals").select("id,status,history,kind,company_name,company_document,occurs_on,dedupe_key,source_url,evidence")
    .eq("workspace_id", workspaceId).in("kind", [...new Set(unique.map(([, c]) => c.kind))])
    .order("collected_at", { ascending: false }).limit(1000);
  if (found.error) throw new Error(found.error.message);
  const known: Known[] = (found.data as (Known & { source_url: string | null })[])
    .map(({ source_url, ...k }) => ({ ...k, sourceUrl: source_url }));

  // Consolidação por oportunidade (pedido do dono, 03/01/2027): mesma empresa+ocasião de fonte diferente
  // não vira um segundo sinal — junta a evidência no registro já existente, uma única oportunidade.
  // Decisão comercial já tomada (aceito/descartado) nunca é sobrescrita sem justificativa: cai no
  // comportamento antigo (só referencia o link no novo sinal, que vai para revisão).
  const consolidations: { id: string; evidence: string; history: Entry[]; note: string }[] = [];
  const rows: Record<string, unknown>[] = [];
  for (const [key, c] of unique) {
    const doubt = ambiguity(c, known) ?? c.needsReview ?? null;
    const similar = doubt ? findSimilar(c, known) : null;
    const manuallyDecided = similar?.status != null && !OPEN.includes(similar.status as Status);
    if (similar?.id && !manuallyDecided && similar.sourceUrl !== c.sourceUrl) {
      const merged = [similar.evidence, `Evidência adicional (${c.sourceUrl ?? c.sourceName}): ${c.evidence}`]
        .filter(Boolean).join("\n").slice(0, 4000);
      consolidations.push({ id: similar.id, evidence: merged, history: Array.isArray(similar.history) ? similar.history as Entry[] : [],
        note: `Consolidado com nova evidência da mesma oportunidade: ${c.sourceUrl ?? c.sourceName}.` });
      known.push({ kind: c.kind, company_name: c.companyName, company_document: c.companyDocument ?? null, occurs_on: c.occursOn,
        dedupe_key: key, sourceUrl: c.sourceUrl, evidence: c.evidence });
      continue;
    }
    const evidence = similar && similar.sourceUrl && similar.sourceUrl !== c.sourceUrl
      ? [c.evidence, `Possível mesma oportunidade também coberta em: ${similar.sourceUrl}`].filter(Boolean).join("\n").slice(0, 2000)
      : c.evidence;
    known.push({ kind: c.kind, company_name: c.companyName, company_document: c.companyDocument ?? null, occurs_on: c.occursOn,
      dedupe_key: key, sourceUrl: c.sourceUrl, evidence: c.evidence });
    // Contratação em volume é sempre hipótese: não presume compra.
    const factLevel: FactLevel = c.kind === "hiring" ? "hypothesis" : c.factLevel
      ?? (c.kind === "ad_lead" || c.kind === "public_purchase" ? "confirmed" : c.kind === "seasonal" ? "forecast" : "hypothesis");
    const confidence = c.confidence ?? (c.kind === "public_purchase" && c.sourceName === "PNCP" ? 90 : null);
    const d = deadlines(c.kind, c.occursOn, rules);
    rows.push({
      workspace_id: workspaceId, kind: c.kind, company_name: c.companyName, description: c.description,
      occurs_on: c.occursOn, city: c.city, source_name: c.sourceName, source_url: c.sourceUrl,
      evidence, score: c.score, dedupe_key: key,
      company_document: c.companyDocument ?? null, company_domain: c.companyDomain ?? null,
      published_on: c.publishedOn ?? null, region: c.region ?? null, zone: c.zone ?? null,
      confidence, fact_level: factLevel, approach_from: d.approachFrom, deadline_on: d.deadlineOn,
      expires_on: expiresOn(c.kind, c.occursOn),
      priority: priority({ ...c, factLevel, confidence }, day, rules, strategy),
      source_id: c.sourceId ?? null, status: doubt ? "needs_review" : "new",
      history: doubt ? [entry("needs_review", null, doubt)] : [],
    });
  }
  for (const c of consolidations) {
    const { error } = await db.from("signals")
      .update({ evidence: c.evidence, history: [...c.history, entry("consolidation", null, c.note)] }).eq("id", c.id);
    if (error) throw new Error(error.message);
  }
  if (!rows.length) return { added: 0, review: 0, consolidated: consolidations.length };
  const { data, error } = await db.from("signals")
    .upsert(rows, { onConflict: "workspace_id,dedupe_key", ignoreDuplicates: true }).select("id,status");
  if (error) throw new Error(error.message);
  return { added: data.length, review: data.filter((r) => r.status === "needs_review").length, consolidated: consolidations.length };
}

/** Devolve quantos são novos. */
export const saveSignals = async (db: SupabaseClient, workspaceId: string, list: NewSignal[]) =>
  (await storeSignals(db, workspaceId, list)).added;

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
    .select("id,kind,company_id,company_name,company_document,company_domain,description,occurs_on,city,source_name,source_url,evidence,score,history")
    .eq("workspace_id", workspaceId).eq("id", id).in("status", OPEN).maybeSingle();
  if (error) throw new Error(error.message);
  if (!s) return { status: "gone" };

  let companyId = s.company_id as string | null;
  if (!companyId) {
    if (choice === "new") companyId = await insertCompany(db, workspaceId, s.company_name, s.city);
    else if (choice) companyId = choice.companyId; // a chave estrangeira garante que é deste workspace
    else {
      const candidates = await loadCandidates({ db, workspaceId, timezone: "", rules: {} });
      const match = matchCompany({ company: s.company_name, document: s.company_document, domain: s.company_domain }, candidates);
      if (match.kind === "review") return { status: "review", candidateId: match.candidateId };
      companyId = match.kind === "match" ? match.id
        : (await upsertCompany(db, workspaceId, { name: s.company_name, document: s.company_document,
          domain: s.company_domain, city: s.city ?? undefined })).id;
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
  const done = await db.from("signals").update({ status: "accepted", opportunity_id: result.id,
    validated_at: new Date().toISOString(), history: [...(s.history as Entry[]), entry("accepted", ownerId)] })
    .eq("workspace_id", workspaceId).eq("id", id).in("status", OPEN).select("id");
  if (done.error) throw new Error(done.error.message);
  return done.data.length ? { status: "accepted", opportunityId: result.id } : { status: "gone" };
}

/** Muda a situação registrando no histórico. false = o sinal não estava em uma situação que permita. */
async function transition(db: SupabaseClient, workspaceId: string, id: string, from: Status[], patch: Record<string, unknown>, log: Entry) {
  const current = await db.from("signals").select("history").eq("workspace_id", workspaceId).eq("id", id).in("status", from).maybeSingle();
  if (current.error) throw new Error(current.error.message);
  if (!current.data) return false;
  const { data, error } = await db.from("signals").update({ ...patch, history: [...(current.data.history as Entry[]), log].slice(-50) })
    .eq("workspace_id", workspaceId).eq("id", id).in("status", from).select("id");
  if (error) throw new Error(error.message);
  return data.length > 0;
}

export const dismissSignal = (db: SupabaseClient, workspaceId: string, id: string, why: string, userId: string | null) =>
  transition(db, workspaceId, id, OPEN, { status: "dismissed", dismiss_reason: why.slice(0, 300) }, entry("dismissed", userId, why));

/**
 * Marca para revisão (também reabre descartado ou expirado). `note` (pedido do dono, 03/01/2027):
 * usado para preservar, no histórico, o fato de que a ocasião já está concluída mesmo quando o sinal
 * volta para revisão como comprador histórico/recorrente — o status de revisão comercial não descarta
 * mais automaticamente um comprador com evidência válida, só a demanda imediata daquela ocasião.
 */
export const flagForReview = (db: SupabaseClient, workspaceId: string, id: string, userId: string | null, note?: string) =>
  transition(db, workspaceId, id, ["new", "dismissed", "expired"], { status: "needs_review", dismiss_reason: null }, entry("needs_review", userId, note));

/**
 * "Evidência pendente" (pedido do dono, 03/01/2027): achado real observado no fluxo assistido (ex.:
 * LinkedIn) cuja URL original não pôde ser capturada ainda (casos reais: Pontosat Internet, Tinbol
 * Tintas, TATÁ Sushi) — preserva o achado em vez de simplesmente perdê-lo, mas nunca como lead pronto:
 * fica fora de OPEN, então acceptSignal nunca aceita automaticamente, e storeSignals/dedupeKey já
 * suportam sourceUrl nulo (cai no fallback por descrição). `note` registra o necessário para alguém
 * complementar depois: termo pesquisado, data de descoberta, motivo da pendência, autor/vínculo.
 */
export const flagEvidencePending = (db: SupabaseClient, workspaceId: string, id: string, userId: string | null, note: string) =>
  transition(db, workspaceId, id, ["new", "needs_review"], { status: "evidence_pending" }, entry("evidence_pending", userId, note));

/**
 * Complementa a evidência que faltava (URL real, obtida depois) e devolve o sinal ao fluxo normal de
 * revisão — nunca aceita automaticamente, nunca pula a revisão humana. Acrescenta a URL à evidência
 * existente (preserva o texto já registrado, nunca sobrescreve).
 */
export async function completeEvidence(db: SupabaseClient, workspaceId: string, id: string, userId: string | null, sourceUrl: string, extraNote?: string) {
  const current = await db.from("signals").select("history,evidence").eq("workspace_id", workspaceId).eq("id", id).eq("status", "evidence_pending").maybeSingle();
  if (current.error) throw new Error(current.error.message);
  if (!current.data) return false;
  const evidence = [current.data.evidence, extraNote].filter(Boolean).join("\n").slice(0, 2000);
  const log = entry("evidence_completed", userId, sourceUrl);
  const { data, error } = await db.from("signals")
    .update({ status: "needs_review", source_url: sourceUrl, evidence, history: [...(current.data.history as Entry[]), log].slice(-50) })
    .eq("workspace_id", workspaceId).eq("id", id).eq("status", "evidence_pending").select("id");
  if (error) throw new Error(error.message);
  return data.length > 0;
}

/** Revisão humana concluída: volta a "novo" e conta como validado agora. */
export const approveReview = (db: SupabaseClient, workspaceId: string, id: string, userId: string | null) =>
  transition(db, workspaceId, id, ["needs_review"], { status: "new", validated_at: new Date().toISOString() }, entry("validated", userId));

/** Avaliação do dono sobre o sinal achado pelo agente: nunca muda o status, só registra no histórico. */
export const FEEDBACK_LABELS = ["Lead bom", "Lead excelente", "Lead irrelevante", "Classificação incorreta",
  "Empresa concorrente", "Evento já realizado", "Compra já encerrada", "Gerou orçamento", "Gerou venda"] as const;
export type FeedbackLabel = (typeof FEEDBACK_LABELS)[number];
export const recordFeedback = (db: SupabaseClient, workspaceId: string, id: string, userId: string | null, label: FeedbackLabel, note?: string) =>
  transition(db, workspaceId, id, STATUSES as unknown as Status[], {}, entry("feedback", userId, note ? `${label}: ${note}` : label));

/**
 * Enriquecimento preliminar (pedido do dono, 02/01/2027): mostra canal de contato possível já na
 * descoberta, sem criar empresa nem contato no CRM. Só registra no histórico, como o feedback —
 * nunca muda status nem company_id. Quem vira contato/empresa de verdade é acceptSignal.
 */
/** `kind` (pedido do dono, 01/01/2027) é opcional: histórico antigo não tinha essa classificação. */
export type PreviewedContact = { channel: "site" | "email" | "phone"; value: string; verified: boolean; kind?: string; sourceUrl?: string | null };
export const previewContacts = (db: SupabaseClient, workspaceId: string, id: string, userId: string | null,
  candidates: PreviewedContact[]) =>
  transition(db, workspaceId, id, STATUSES as unknown as Status[], {}, entry("enrichment", userId, JSON.stringify(candidates)));

/** Últimos canais propostos (mais recente primeiro), para exibir na lista antes de aceitar o sinal. */
export function lastPreviewedContacts(history: { action: string; note?: string }[]) {
  const last = [...history].reverse().find((h) => h.action === "enrichment");
  if (!last?.note) return [] as PreviewedContact[];
  try { return JSON.parse(last.note) as PreviewedContact[]; }
  catch { return []; }
}

/**
 * Investigação complementar (pedido do dono, 03/01/2027): registra o texto de confirmação no
 * histórico, como o enriquecimento de contato — nunca muda status/cluster sozinha.
 */
export const previewConfirmation = (db: SupabaseClient, workspaceId: string, id: string, userId: string | null, summary: string) =>
  transition(db, workspaceId, id, STATUSES as unknown as Status[], {}, entry("confirmation", userId, summary));

/** Último texto de confirmação (mais recente primeiro), para ler antes de aceitar o sinal. */
export function lastConfirmation(history: { action: string; note?: string }[]) {
  return [...history].reverse().find((h) => h.action === "confirmation")?.note ?? null;
}

/**
 * Reclassificação automática (pedido do dono, 03/01/2027): quando a investigação complementar
 * confirma a ocasião, atualiza evidência/data/fact_level/prioridade do sinal já existente, preservando
 * a classificação anterior no histórico. Decisão comercial manual (aceito/descartado) nunca é
 * sobrescrita — o gate é o mesmo `transition`/OPEN usado pelo resto do módulo.
 */
export async function reclassifyAfterConfirmation(db: SupabaseClient, workspaceId: string, id: string, userId: string | null,
  confirmation: { summary: string; occasionConfirmed?: boolean; occursOn?: string | null; sourceUrl?: string | null }) {
  const note = confirmation.summary.slice(0, 1000);
  const row = await db.from("signals")
    .select("status,kind,company_name,occurs_on,source_url,evidence,score,confidence,fact_level,priority")
    .eq("workspace_id", workspaceId).eq("id", id).maybeSingle();
  if (row.error) throw new Error(row.error.message);
  if (!row.data) return { reclassified: false as const };
  const before = { factLevel: row.data.fact_level as FactLevel, priority: row.data.priority as number };
  if (!confirmation.occasionConfirmed || !OPEN.includes(row.data.status as Status)) {
    await previewConfirmation(db, workspaceId, id, userId, note);
    return { reclassified: false as const, before };
  }
  const { day, rules, strategy } = await context(db, workspaceId);
  const factLevel: FactLevel = "confirmed";
  const sourceUrl = confirmation.sourceUrl ?? (row.data.source_url as string | null);
  const occursOn = confirmation.occursOn ?? (row.data.occurs_on as string | null);
  const newPriority = priority({ kind: row.data.kind as Kind, occursOn, factLevel, sourceUrl,
    score: row.data.score as number | null, confidence: row.data.confidence as number | null }, day, rules, strategy);
  const evidence = [row.data.evidence, `Confirmado por investigação complementar: ${note}`].filter(Boolean).join("\n").slice(0, 4000);
  const reclassNote = `Investigação complementar confirmou a ocasião. Antes: ${before.factLevel} (prioridade ${before.priority}); depois: confirmado (prioridade ${newPriority}).`;
  const ok = await transition(db, workspaceId, id, OPEN, { fact_level: factLevel, occurs_on: occursOn, source_url: sourceUrl, evidence, priority: newPriority },
    entry("reclassification", userId, reclassNote));
  return { reclassified: ok, before, after: ok ? { factLevel, priority: newPriority, occursOn } : undefined };
}

/**
 * Últimas avaliações do dono (mais recentes primeiro): contexto para o agente, nunca reescreve
 * sozinho os critérios de commercial-knowledge.ts — quem lê isso decide se algo vira regra nova.
 */
export async function recentFeedback(db: SupabaseClient, workspaceId: string, limit = 10): Promise<{ at: string; note: string }[]> {
  const { data, error } = await db.from("signals").select("history").eq("workspace_id", workspaceId);
  if (error) throw new Error(error.message);
  return ((data ?? []) as { history: Entry[] }[])
    .flatMap((r) => r.history ?? [])
    .filter((h): h is Entry & { note: string } => h.action === "feedback" && Boolean(h.note))
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, limit)
    .map((h) => ({ at: h.at, note: h.note }));
}

export const BATCH_MAX = 20;
/** Aceite em lote: só sinais "novos". Empresa parecida ou conta protegida ficam para decisão individual. */
export async function acceptBatch(db: SupabaseClient, workspace: Parameters<typeof acceptSignal>[1], userId: string, ids: string[]) {
  const out = { accepted: 0, review: 0, blocked: 0, skipped: 0, failed: 0 };
  for (const id of ids.slice(0, BATCH_MAX)) {
    try {
      const open = await db.from("signals").select("id").eq("workspace_id", workspace.id).eq("id", id).eq("status", "new").maybeSingle();
      const result = open.data ? await acceptSignal(db, workspace, userId, id) : { status: "gone" as const };
      out[result.status === "gone" ? "skipped" : result.status]++;
    } catch (e) {
      console.error(e);
      out.failed++;
    }
  }
  return out;
}

/** Expira vencidos, devolve à revisão o que envelheceu sem data e recalcula prazos e prioridade. Idempotente. */
export async function refreshSignals(db: SupabaseClient, workspaceId: string, now = new Date()) {
  const { rules, strategy } = await context(db, workspaceId);
  const ws = await db.from("workspaces").select("timezone").eq("id", workspaceId).single();
  if (ws.error) throw new Error(ws.error.message);
  const day = today(ws.data.timezone, now);
  type Open = {
    id: string; kind: Kind; status: "new" | "needs_review"; occurs_on: string | null; expires_on: string | null; source_url: string | null;
    score: number | null; confidence: number | null; fact_level: FactLevel; city: string | null; region: string | null;
    zone: string | null; priority: number | null; approach_from: string | null; deadline_on: string | null;
    collected_at: string; validated_at: string | null; history: Entry[];
  };
  const open: Open[] = [];
  for (let from = 0; ; from += 500) {
    const page = await db.from("signals")
      .select("id,kind,status,occurs_on,expires_on,source_url,score,confidence,fact_level,city,region,zone,priority,approach_from,deadline_on,collected_at,validated_at,history")
      .eq("workspace_id", workspaceId).in("status", OPEN).order("id").range(from, from + 499);
    if (page.error) throw new Error(page.error.message);
    open.push(...(page.data as Open[]));
    if (page.data.length < 500) break;
  }
  const stats = { expired: 0, stale: 0, updated: 0 };
  for (const s of open) {
    const d = deadlines(s.kind, s.occurs_on, rules);
    const expires = s.expires_on ?? expiresOn(s.kind, s.occurs_on);
    const patch: Record<string, unknown> = {};
    const next = {
      approach_from: d.approachFrom, deadline_on: d.deadlineOn, expires_on: expires,
      priority: priority({ kind: s.kind, occursOn: s.occurs_on, factLevel: s.fact_level, sourceUrl: s.source_url,
        score: s.score, confidence: s.confidence, city: s.city, region: s.region, zone: s.zone }, day, rules, strategy),
    };
    for (const [key, value] of Object.entries(next)) if (s[key as keyof typeof next] !== value) patch[key] = value;
    if (expires && expires < day) {
      Object.assign(patch, { status: "expired", history: [...s.history, entry("expired", null)].slice(-50) });
      stats.expired++;
    } else if (s.status === "new" && !s.occurs_on && expiresOn(s.kind, "x") !== null
      && daysBetween((s.validated_at ?? s.collected_at).slice(0, 10), day) > REVALIDATE_DAYS) {
      Object.assign(patch, { status: "needs_review", history: [...s.history, entry("needs_review", null, "Sinal antigo: revalidar.")].slice(-50) });
      stats.stale++;
    }
    if (!Object.keys(patch).length) continue;
    const { error } = await db.from("signals").update(patch).eq("workspace_id", workspaceId).eq("id", s.id).eq("status", s.status);
    if (error) throw new Error(error.message);
    stats.updated++;
  }
  return stats;
}
