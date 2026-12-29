/**
 * Reuniões: autorização registrada, transcrição, revisão humana e execução no CRM.
 * Exige cliente service_role; workspace e papel são conferidos por quem chama. Nada é enviado.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { sha256 } from "@/lib/crypto";
import { today } from "@/lib/format";
import type { AiDeps } from "@/modules/ai/client";
import { addFact, deleteFact, type Kind } from "@/modules/companies/memory";
import { opportunityBlocked } from "@/modules/crm/protection";
import type { Fetch } from "@/modules/ads/http";
import { loadCatalog } from "@/modules/kits/catalog";
import { isOption, productOption } from "@/modules/sales/briefing";
import { createOptionVersion } from "@/modules/sales/quoting";
import { loadConfirmed, missingColumn } from "@/modules/crm/confirmed";
import { extract, FACT_KINDS, type Fact, type FactKind } from "./extract";
import { transcribe, type TranscriptionConfig } from "./transcribe";
import { AUDIO, audioSeconds, flatten, isUnclear, MAX_AUDIO, parseTranscript, sniffAudio, type AudioMime, type Segment } from "./transcript";

export const BASIS = {
  participants_consent: "Participantes avisados e de acordo com a gravação",
  transcript_provided: "Transcrição ou ata fornecida por quem participou",
  own_notes: "Anotações próprias (sem gravação)",
} as const;
export type Basis = keyof typeof BASIS;
export type Meeting = {
  id: string; workspace_id: string; title: string; held_on: string | null; company_id: string | null; contact_id: string | null;
  opportunity_id: string | null; consent_basis: Basis; consent_note: string | null; purpose: string; participants: string | null;
  retention_until: string; source: "audio" | "transcript" | "notes"; transcript_origin: "imported" | "provider" | "notes" | null;
  audio_path: string | null; audio_mime: string | null; audio_seconds?: number | null; status: "awaiting_transcript" | "transcribing" | "transcribed" | "extracted" | "applied" | "revoked";
  segments: Segment[]; facts: Fact[]; facts_source: "ai" | "rules" | null; error: string | null; quote_id: string | null; created_at: string;
};
export const ORIGIN = { imported: "Transcrição importada (não foi gerada pelo Radar)", provider: "Transcrição automática do provedor", notes: "Ata ou anotações (não é transcrição)" } as const;

export const missingTable = (e: { code?: string } | null | undefined) => !!e && (e.code === "42P01" || e.code === "PGRST205");
function ok<T>(r: { data: unknown; error: { message: string; code?: string } | null }) {
  if (r.error) throw new Error(r.error.code === "23505" ? "Essa transcrição já foi importada." : r.error.message);
  return r.data as T;
}
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function getMeeting(db: SupabaseClient, ws: string, id: string): Promise<Meeting | null> {
  if (!UUID.test(id)) return null;
  return ok<Meeting | null>(await db.from("meetings").select("*").eq("workspace_id", ws).eq("id", id).maybeSingle());
}
async function must(db: SupabaseClient, ws: string, id: string) {
  const m = await getMeeting(db, ws, id);
  if (!m) throw new Error("Reunião não encontrada.");
  if (m.status === "revoked") throw new Error("A autorização desta reunião foi revogada.");
  return m;
}
const patch = async (db: SupabaseClient, ws: string, id: string, values: Record<string, unknown>) =>
  ok(await db.from("meetings").update(values).eq("workspace_id", ws).eq("id", id).neq("status", "revoked"));

const content = (segments: Segment[]) => ({
  segments, search_text: flatten(segments), content_hash: sha256(flatten(segments).toLowerCase().replace(/\s+/g, " ")),
});

export type NewMeeting = {
  title: string; heldOn: string; companyId?: string | null; contactId?: string | null; opportunityId?: string | null;
  basis: string; consentNote?: string; consentConfirmed: boolean; purpose: string; participants?: string;
  retentionDays: number; userId: string; transcript?: string; asNotes?: boolean;
};

export async function createMeeting(db: SupabaseClient, ws: string, o: NewMeeting) {
  if (!o.consentConfirmed || !Object.hasOwn(BASIS, o.basis)) throw new Error("Registre a autorização e confirme que ela existe.");
  const title = o.title.trim().slice(0, 160), purpose = o.purpose.trim().slice(0, 300);
  if (!title || !purpose) throw new Error("Informe o título e a finalidade.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(o.heldOn)) throw new Error("Informe a data da reunião.");
  if (!Number.isInteger(o.retentionDays) || o.retentionDays < 1 || o.retentionDays > 1825) throw new Error("Retenção entre 1 e 1825 dias.");
  let company = o.companyId || null, contact = o.contactId || null;
  if (o.opportunityId) {
    const opp = ok<{ company_id: string | null; contact_id: string | null } | null>(
      await db.from("opportunities").select("company_id,contact_id").eq("workspace_id", ws).eq("id", o.opportunityId).maybeSingle());
    if (!opp) throw new Error("Oportunidade não encontrada.");
    company ??= opp.company_id;
    contact ??= opp.contact_id;
  }
  const text = o.transcript?.trim();
  return ok<{ id: string }>(await db.from("meetings").insert({
    workspace_id: ws, title, held_on: o.heldOn, company_id: company, contact_id: contact, opportunity_id: o.opportunityId || null,
    consent_basis: o.basis, consent_note: o.consentNote?.trim().slice(0, 500) || null, consent_confirmed: true, consent_by: o.userId,
    purpose, participants: o.participants?.trim().slice(0, 500) || null,
    retention_until: new Date(Date.now() + o.retentionDays * 864e5).toISOString().slice(0, 10),
    source: text ? (o.asNotes ? "notes" : "transcript") : "audio",
    ...(text ? { ...content(parseTranscript(text)), status: "transcribed", transcript_origin: o.asNotes ? "notes" : "imported" } : {}),
  }).select("id").single()).id;
}

/** A busca cobre a transcrição e o resumo (fatos não rejeitados). O hash continua só da transcrição. */
const searchText = (segments: Segment[], facts: Fact[]) => [flatten(segments),
  ...facts.filter((f) => f.status !== "rejected").map((f) => `${FACT_KINDS[f.kind]}: ${f.text}${f.responsible ? ` (${f.responsible})` : ""}`)].join("\n");

const folder = (ws: string, id: string) => `${ws}/meetings/${id}`;
/** Nomes que os navegadores usam para os mesmos formatos. */
const ALIASES: Record<string, string> = { "audio/x-m4a": "audio/mp4", "audio/x-wav": "audio/wav", "audio/mp3": "audio/mpeg" };

/** O caminho é escolhido aqui; o envio vai direto do navegador ao armazenamento privado. */
export async function prepareAudio(db: SupabaseClient, ws: string, id: string, type: string, size: number) {
  const m = await must(db, ws, id);
  if (m.source !== "audio" || m.segments.length) throw new Error("Esta reunião não espera áudio.");
  if (m.consent_basis !== "participants_consent") throw new Error("Áudio exige que os participantes tenham sido avisados e concordado.");
  const mime = ALIASES[type] ?? type;
  if (!Object.hasOwn(AUDIO, mime)) throw new Error("Envie MP3, M4A, WAV, OGG ou WEBM.");
  if (!(size > 0) || size > MAX_AUDIO) throw new Error("Áudio vazio ou acima de 25 MB.");
  const path = `${folder(ws, id)}/${crypto.randomUUID()}.${AUDIO[mime as AudioMime]}`;
  const { data, error } = await db.storage.from("private-files").createSignedUploadUrl(path);
  if (error || !data) throw new Error("Não foi possível preparar o envio.");
  return { path, token: data.token };
}

const download = async (db: SupabaseClient, path: string) => {
  const { data, error } = await db.storage.from("private-files").download(path);
  if (error || !data) throw new Error("Arquivo não encontrado.");
  return new Uint8Array(await data.arrayBuffer());
};
const removeFile = async (db: SupabaseClient, path: string) => {
  const { error } = await db.storage.from("private-files").remove([path]);
  if (error) throw new Error("Não foi possível apagar o áudio. Tente de novo.");
};

/** Confere o arquivo já gravado; o que não for áudio de verdade é apagado. */
export async function attachAudio(db: SupabaseClient, ws: string, id: string, path: string) {
  const m = await must(db, ws, id);
  if (!new RegExp(`^${folder(ws, m.id)}/[0-9a-f-]{36}\\.[a-z0-9]{3,4}$`).test(path)) throw new Error("Caminho inválido.");
  const bytes = await download(db, path);
  const mime = sniffAudio(bytes);
  if (!mime || bytes.length > MAX_AUDIO || !path.endsWith(`.${AUDIO[mime]}`)) {
    await removeFile(db, path);
    throw new Error("O arquivo não é um áudio válido do tipo informado.");
  }
  if (m.audio_path && m.audio_path !== path) await removeFile(db, m.audio_path);
  await patch(db, ws, id, { audio_path: path, audio_mime: mime, audio_size: bytes.length, error: null });
  // Gravação à parte: sem a migração 0043 o envio do áudio continua funcionando.
  const duration = await db.from("meetings").update({ audio_seconds: audioSeconds(bytes, mime) })
    .eq("workspace_id", ws).eq("id", id).neq("status", "revoked");
  if (duration.error && !missingColumn(duration.error)) throw new Error(duration.error.message);
}

/** Uma chamada paga por pedido: falha volta para a tela, sem repetição automática. */
export async function runTranscription(db: SupabaseClient, ws: string, id: string, cfg: TranscriptionConfig | null, f: Fetch) {
  const m = await getMeeting(db, ws, id);
  if (!m || m.status !== "transcribing" || m.segments.length) return;
  try {
    if (!cfg) throw new Error("Transcrição automática não configurada.");
    if (!m.audio_path) throw new Error("Sem áudio.");
    const bytes = await download(db, m.audio_path);
    const mime = sniffAudio(bytes);
    if (!mime) throw new Error("O arquivo não é um áudio válido.");
    const segments = await transcribe(f, cfg, bytes, mime);
    // Revogada durante a chamada: a condição na situação impede a gravação.
    ok(await db.from("meetings").update({ ...content(segments), status: "transcribed", transcript_origin: "provider", error: null })
      .eq("workspace_id", ws).eq("id", id).eq("status", "transcribing"));
  } catch (e) {
    ok(await db.from("meetings").update({ status: "awaiting_transcript", error: (e instanceof Error ? e.message : String(e)).slice(0, 500) })
      .eq("workspace_id", ws).eq("id", id).eq("status", "transcribing"));
  }
}

/** Correção humana de um trecho (ou importação de texto para uma reunião ainda sem ele). Invalida a extração. */
export async function correctTranscript(db: SupabaseClient, ws: string, id: string, text: string) {
  const m = await must(db, ws, id);
  if (m.status === "applied") throw new Error("Os fatos já foram aplicados; a transcrição não muda mais.");
  const segments = parseTranscript(text).map((s) => ({ ...s, unclear: isUnclear(s.text) }));
  await patch(db, ws, id, {
    ...content(segments), status: "transcribed", facts: [], facts_source: null, error: null,
    transcript_origin: m.transcript_origin ?? "imported",
  });
}

export async function extractFacts(db: SupabaseClient, ws: string, id: string, ai?: AiDeps) {
  const m = await must(db, ws, id);
  if (!m.segments.length) throw new Error("Ainda não há transcrição.");
  if (m.status === "applied") throw new Error("Os fatos já foram aplicados.");
  const r = await extract(m.segments, m.held_on ?? today(), ai);
  await patch(db, ws, id, { facts: r.facts, facts_source: r.source, status: "extracted", search_text: searchText(m.segments, r.facts) });
  return r;
}

export type Decision = {
  id: string; approve: boolean; kind?: string; text?: string; task?: boolean;
  /** Nome citado (texto) e, para a tarefa, a pessoa da equipe. */
  responsible?: string; assigneeId?: string | null;
};
/** O que a pessoa confirmou na revisão. Vazio = não muda. */
export type Confirmed = { quantity?: number | null; budgetCents?: number | null; productId?: string | null };
export type Apply = { decisions: Decision[]; deliveryFact?: string | null; nextActionFact?: string | null; confirmed?: Confirmed; userId?: string };

/** Campos a gravar na oportunidade. Roda com service_role: o produto é conferido aqui. */
async function confirmedChanges(db: SupabaseClient, ws: string, c: Confirmed) {
  const positive = (n: number, label: string, max: number) => {
    if (!Number.isInteger(n) || n < 1 || n > max) throw new Error(`${label} inválido(a).`);
    return n;
  };
  const changes: Record<string, unknown> = {};
  if (c.quantity != null) changes.confirmed_quantity = positive(c.quantity, "Quantidade", 100_000);
  if (c.budgetCents != null) changes.confirmed_budget_cents = positive(c.budgetCents, "Orçamento", 100_000_000_000);
  if (c.productId) {
    const found = UUID.test(c.productId)
      && ok<{ id: string } | null>(await db.from("products").select("id").eq("workspace_id", ws).eq("id", c.productId).maybeSingle());
    if (!found) throw new Error("Produto não encontrado.");
    changes.confirmed_product_id = c.productId;
  }
  return changes;
}
const MEMORY: Partial<Record<FactKind, Kind>> = { requirement: "preference", decision: "fact", objection: "objection" };

/**
 * Só o que a pessoa marcou. Repetir não duplica: a tarefa usa o id do fato, a atividade o id da reunião
 * e a memória reconhece o mesmo valor.
 */
export async function applyReview(db: SupabaseClient, ws: string, id: string, o: Apply) {
  const m = await must(db, ws, id);
  if (m.status !== "extracted" && m.status !== "applied") throw new Error("Extraia os fatos antes de aplicar.");
  if (m.opportunity_id && await opportunityBlocked(db, ws, m.opportunity_id)) throw new Error("Carteira protegida: peça a liberação à gestão.");
  const values = await confirmedChanges(db, ws, o.confirmed ?? {});
  if (Object.keys(values).length && !m.opportunity_id) throw new Error("Vincule a reunião a uma oportunidade.");
  const by = new Map(o.decisions.map((d) => [d.id, d]));
  const assignees = [...new Set(o.decisions.flatMap((d) => (d.approve && d.task && d.assigneeId) || []))];
  if (assignees.length) {
    const members = assignees.every((a) => UUID.test(a)) ? ok<{ user_id: string }[]>(await db.from("memberships")
      .select("user_id").eq("workspace_id", ws).is("revoked_at", null).in("user_id", assignees)) : [];
    if (members.length !== assignees.length) throw new Error("Responsável não faz parte da operação.");
  }
  const facts: Fact[] = m.facts.map((f) => {
    const d = by.get(f.id);
    if (!d || f.applied) return f;
    const kind = d.kind && Object.hasOwn(FACT_KINDS, d.kind) ? d.kind as FactKind : f.kind;
    const responsible = d.responsible === undefined ? f.responsible ?? null : d.responsible.trim().slice(0, 80) || null;
    return { ...f, kind, responsible, text: d.text?.trim().slice(0, 300) || f.text, status: d.approve ? "approved" as const : "rejected" as const };
  });
  let tasks = 0;
  const notes: string[] = [];
  for (const f of facts) {
    if (f.status !== "approved" || f.applied) continue;
    if (by.get(f.id)?.task) {
      ok(await db.from("tasks").upsert({
        id: f.id, workspace_id: ws, opportunity_id: m.opportunity_id, title: `${FACT_KINDS[f.kind]}: ${f.text}`.slice(0, 200),
        due_at: f.date ? `${f.date}T12:00:00-03:00` : null, assignee_id: by.get(f.id)!.assigneeId || null,
      }, { onConflict: "id", ignoreDuplicates: true }));
      tasks++;
    }
    const kind = MEMORY[f.kind];
    if (kind && m.company_id) {
      const r = await addFact(db, ws, {
        companyId: m.company_id, contactId: m.contact_id, kind, key: `reunião ${f.id.slice(0, 8)}`, value: f.text,
        sourceType: "conversation", sourceId: `meeting:${m.id}:${f.id}`, sourceUrl: `/reunioes/${m.id}`, eventDate: m.held_on,
        authorId: o.userId,
      });
      if ("error" in r) notes.push(r.error);
    }
    f.applied = true;
  }
  if (m.opportunity_id) {
    const approved = (fid?: string | null) => facts.find((f) => f.id === fid && f.status === "approved");
    const delivery = approved(o.deliveryFact)?.date, next = approved(o.nextActionFact)?.text;
    const changes = { ...(delivery ? { desired_delivery: delivery } : {}), ...(next ? { next_action: next } : {}) };
    if (Object.keys(changes).length) ok(await db.from("opportunities").update(changes).eq("workspace_id", ws).eq("id", m.opportunity_id));
    if (Object.keys(values).length) {
      const saved = await db.from("opportunities").update(values).eq("workspace_id", ws).eq("id", m.opportunity_id);
      if (saved.error && !missingColumn(saved.error)) throw new Error(saved.error.message);
      if (saved.error) notes.push("Quantidade, orçamento e produto não foram gravados: aplique a migração 0043.");
    }
    ok(await db.from("activities").upsert({
      id: m.id, workspace_id: ws, opportunity_id: m.opportunity_id, kind: "meeting", body: `Reunião revisada: ${m.title}`,
    }, { onConflict: "id", ignoreDuplicates: true }));
  }
  await patch(db, ws, id, { facts, status: "applied", search_text: searchText(m.segments, facts) });
  return { tasks, notes: [...new Set(notes)] };
}

/** Texto para a pessoa revisar e enviar por onde quiser. Só repete o que foi aprovado. */
export function followUp(m: Meeting) {
  const list = m.facts.filter((f) => f.status === "approved");
  if (!list.length) return "";
  return `Olá! Segue o resumo da nossa conversa (${m.title}):\n\n` +
    list.map((f) => `- ${FACT_KINDS[f.kind]}: ${f.text}`).join("\n") + "\n\nPode confirmar se está correto?";
}

export type QuoteRequest = {
  productId: string; quantity: number; billedBy: string; neededBy: string | null; today: string; quoteDays: number;
  rules: Parameters<typeof productOption>[1]["rules"];
};

/** Proposta em rascunho pelo fluxo de cotações existente. Preço, custo e prazo vêm do catálogo. */
export async function quoteDraft(db: SupabaseClient, ws: string, id: string, o: QuoteRequest) {
  const m = await must(db, ws, id);
  if (m.quote_id) return { quoteId: m.quote_id, already: true, overBudgetCents: 0 };
  if (m.status !== "applied") throw new Error("Revise e aplique os fatos antes da proposta.");
  if (!m.opportunity_id) throw new Error("Vincule a reunião a uma oportunidade.");
  if (await opportunityBlocked(db, ws, m.opportunity_id)) throw new Error("Carteira protegida: cotação bloqueada até a gestão liberar.");
  if (!Number.isInteger(o.quantity) || o.quantity < 1 || !o.billedBy.trim()) throw new Error("Informe quantidade e quem fatura.");
  const product = (await loadCatalog(db, ws)).find((p) => p.id === o.productId);
  if (!product) throw new Error("Produto não encontrado.");
  const option = productOption(product, {
    quantity: o.quantity, today: o.today, neededBy: o.neededBy, rules: o.rules,
    extras: { freightCents: 0, discountCents: 0, engravingCostCents: null, packagingCostCents: null, freightCostCents: null },
  }, "", {});
  if (!isOption(option)) throw new Error(`${option.title}: ${option.problems.join(", ")}.`);
  // Só um envio ganha o direito de criar o orçamento.
  const claim = ok<{ id: string }[]>(await db.from("meetings").update({ quote_claimed_at: new Date().toISOString() })
    .eq("workspace_id", ws).eq("id", id).is("quote_id", null)
    .or(`quote_claimed_at.is.null,quote_claimed_at.lt.${new Date(Date.now() - 120_000).toISOString()}`).select("id"));
  if (!claim.length) throw new Error("A proposta já está sendo criada. Confira as cotações.");
  const made = await createOptionVersion(db, {
    workspaceId: ws, opportunityId: m.opportunity_id, billedBy: o.billedBy.trim(), option, neededBy: o.neededBy,
    freightCents: 0, discountCents: 0, today: o.today, quoteDays: o.quoteDays,
  });
  if ("error" in made) {
    await patch(db, ws, id, { quote_claimed_at: null });
    throw new Error(made.error);
  }
  await patch(db, ws, id, { quote_id: made.quoteId });
  // O orçamento confirmado só serve de comparação: preço e total vêm do catálogo.
  const budget = (await loadConfirmed(db, ws, m.opportunity_id))?.budgetCents;
  return { quoteId: made.quoteId, already: false, overBudgetCents: budget ? Math.max(0, option.totalCents - budget) : 0 };
}

/** `companyId` ausente = manter (ou a da oportunidade); null = sem empresa. */
export type Link = { opportunityId: string | null; companyId?: string | null; confirmed: boolean; userId?: string };

/**
 * Troca a empresa ou a oportunidade durante a revisão. Tarefas, registro e memória já aplicados mudam de vínculo
 * (mesmos ids: nada é duplicado). Campos já gravados na oportunidade anterior não são desfeitos em silêncio.
 */
export async function relinkMeeting(db: SupabaseClient, ws: string, id: string, o: Link) {
  const m = await must(db, ws, id);
  if (!o.confirmed) throw new Error("Confirme a troca do vínculo.");
  const claimed = (m as { quote_claimed_at?: string | null }).quote_claimed_at;
  if (m.quote_id || (claimed && Date.parse(claimed) > Date.now() - 120_000)) {
    throw new Error("A reunião já gerou uma proposta: o vínculo não muda. Registre outra reunião.");
  }
  const opportunityId = o.opportunityId || null;
  let companyId = o.companyId === undefined ? (opportunityId ? null : m.company_id) : o.companyId || null, contactId = m.contact_id;
  if (opportunityId) {
    const opp = UUID.test(opportunityId) ? ok<{ company_id: string | null; contact_id: string | null } | null>(
      await db.from("opportunities").select("company_id,contact_id").eq("workspace_id", ws).eq("id", opportunityId).maybeSingle()) : null;
    if (!opp) throw new Error("Oportunidade não encontrada.");
    if (companyId && opp.company_id !== companyId) throw new Error("A oportunidade é de outra empresa.");
    if (await opportunityBlocked(db, ws, opportunityId)) throw new Error("Carteira protegida: peça a liberação à gestão.");
    companyId = opp.company_id;
    contactId = opp.contact_id;
  }
  if (companyId) {
    const found = UUID.test(companyId) && ok<{ id: string } | null>(await db.from("companies").select("id").eq("workspace_id", ws).eq("id", companyId).maybeSingle());
    if (!found) throw new Error("Empresa não encontrada.");
  }
  // Contato de outra empresa não acompanha a reunião.
  if (contactId) {
    const contact = ok<{ company_id: string | null } | null>(await db.from("contacts").select("company_id").eq("workspace_id", ws).eq("id", contactId).maybeSingle());
    if (!contact || contact.company_id !== companyId) contactId = null;
  }
  if (opportunityId === m.opportunity_id && companyId === m.company_id) return { notes: [] as string[] };

  const notes: string[] = [];
  const applied = m.facts.filter((f) => f.applied);
  const ids = applied.map((f) => f.id);
  if (ids.length) ok(await db.from("tasks").update({ opportunity_id: opportunityId }).eq("workspace_id", ws).in("id", ids));
  if (m.opportunity_id && m.opportunity_id !== opportunityId && m.status === "applied") {
    if (opportunityId) ok(await db.from("activities").update({ opportunity_id: opportunityId }).eq("workspace_id", ws).eq("id", m.id));
    else ok(await db.from("activities").delete().eq("workspace_id", ws).eq("id", m.id));
    ok(await db.from("activities").insert({ workspace_id: ws, opportunity_id: m.opportunity_id, kind: "meeting",
      body: `Reunião "${m.title}" desvinculada: confira entrega desejada, próximo passo e dados confirmados.` }));
    notes.push("Confira na oportunidade anterior a entrega desejada, o próximo passo e os dados confirmados: não foram desfeitos.");
  }
  if (companyId !== m.company_id) {
    // A memória de um cliente não pode ficar no outro.
    const memory = await db.from("company_memory").select("id").eq("workspace_id", ws).like("source_id", `meeting:${m.id}:%`);
    if (memory.error && !missingTable(memory.error)) throw new Error(memory.error.message);
    for (const row of (memory.data ?? []) as { id: string }[]) await deleteFact(db, ws, row.id);
    for (const f of applied) {
      const kind = MEMORY[f.kind];
      if (!kind || !companyId) continue;
      const r = await addFact(db, ws, {
        companyId, contactId, kind, key: `reunião ${f.id.slice(0, 8)}`, value: f.text,
        sourceType: "conversation", sourceId: `meeting:${m.id}:${f.id}`, sourceUrl: `/reunioes/${m.id}`, eventDate: m.held_on,
        authorId: o.userId,
      });
      if ("error" in r) notes.push(r.error);
    }
  }
  // Na oportunidade nova falta o registro da revisão: aplicar de novo não duplica.
  if (opportunityId && !m.opportunity_id && m.status === "applied") {
    ok(await db.from("activities").upsert({ id: m.id, workspace_id: ws, opportunity_id: opportunityId, kind: "meeting", body: `Reunião revisada: ${m.title}` },
      { onConflict: "id", ignoreDuplicates: true }));
  }
  await patch(db, ws, id, { opportunity_id: opportunityId, company_id: companyId, contact_id: contactId });
  return { notes };
}

/** Apaga também os envios que não chegaram a ser concluídos. */
async function removeFolder(db: SupabaseClient, ws: string, id: string, known: string | null) {
  const listed = await db.storage.from("private-files").list(folder(ws, id), { limit: 100 });
  if (listed.error) throw new Error("Não foi possível apagar o áudio. Tente de novo.");
  const paths = new Set((listed.data ?? []).map((f) => `${folder(ws, id)}/${f.name}`));
  if (known) paths.add(known);
  for (const path of paths) await removeFile(db, path);
}

/** Apaga áudio, texto, fatos e o que virou memória. Tarefas já criadas continuam. */
export async function revoke(db: SupabaseClient, ws: string, id: string) {
  const m = await getMeeting(db, ws, id);
  if (!m) throw new Error("Reunião não encontrada.");
  // Numa só gravação o texto sai e o trabalho em andamento fica barrado; o caminho do áudio fica até o arquivo sumir.
  ok(await db.from("meetings").update({
    status: "revoked", segments: [], search_text: "", content_hash: null, facts: [], facts_source: null,
    participants: null, consent_note: null, error: null,
  }).eq("workspace_id", ws).eq("id", id));
  const memory = await db.from("company_memory").select("id").eq("workspace_id", ws).like("source_id", `meeting:${m.id}:%`);
  if (memory.error && !missingTable(memory.error)) throw new Error(memory.error.message);
  for (const row of (memory.data ?? []) as { id: string }[]) await deleteFact(db, ws, row.id);
  if (m.source !== "audio") return;
  await removeFolder(db, ws, id, m.audio_path);
  ok(await db.from("meetings").update({ audio_path: null, audio_mime: null, audio_size: null }).eq("workspace_id", ws).eq("id", id));
}

export async function removeMeeting(db: SupabaseClient, ws: string, id: string) {
  await revoke(db, ws, id);
  ok(await db.from("meetings").delete().eq("workspace_id", ws).eq("id", id));
}

/** Vencidas, e revogadas cujo áudio ainda não saiu. Uma falha não impede as outras. */
export async function purgeExpired(db: SupabaseClient, now = today()) {
  const due = await db.from("meetings").select("id,workspace_id").lt("retention_until", now).neq("status", "revoked").limit(50);
  if (due.error) {
    if (missingTable(due.error)) return 0;
    throw new Error(due.error.message);
  }
  const pending = ok<{ id: string; workspace_id: string }[]>(
    await db.from("meetings").select("id,workspace_id").eq("status", "revoked").not("audio_path", "is", null).limit(50));
  let done = 0;
  for (const m of [...(due.data as { id: string; workspace_id: string }[]), ...pending]) {
    try { await revoke(db, m.workspace_id, m.id); done++; }
    catch (e) { console.error("retenção de reunião", m.id, e instanceof Error ? e.message : e); }
  }
  return done;
}
