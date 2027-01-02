"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { phoneE164 } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { parseXlsx } from "@/lib/xlsx";
import { rowsToSignals } from "@/modules/intel/import";
import { DISMISS_REASONS, FACT_LEVELS } from "@/modules/intel/rules";
import { parseCsv } from "@/modules/radar/csv";
import { decodeBody } from "@/modules/radar/net";
import { isoDate } from "@/modules/radar/text";
import { normalizeDocument, normalizeDomain } from "@/modules/radar/match";
import { manualConnector } from "@/modules/signals/connectors";
import { confirmOccasion, discoverContacts } from "@/modules/signals/enrichment";
import { searchDeps } from "@/modules/intel/research-deps";
import { acceptBatch, acceptSignal, approveReview, BATCH_MAX, completeEvidence as completeEvidenceService, dismissSignal, FEEDBACK_LABELS, flagForReview,
  previewConfirmation, previewContacts, recordFeedback, saveSignals, storeSignals, type Accepted, type Choice } from "@/modules/signals/service";
import { KINDS } from "@/modules/signals/signal";

const back = "/sinais";
const uuid = (v: unknown) => z.uuid().safeParse(v).data;

export async function saveSignalPhone(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const id = uuid(form.get("id"));
  const phone = phoneE164(String(form.get("phone") ?? ""));
  if (!id) return fail(back, "Sinal inválido.");
  if (form.get("phone") && !phone) return fail(back, "Telefone inválido.");
  const { error } = await supabase.from("signals").update({ phone }).eq("workspace_id", workspace.id).eq("id", id);
  if (error) return fail(back, error.message);
  revalidatePath(back);
  done(back, "Telefone salvo.");
}

export async function addSignal(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  let added = 0, problem = "";
  try {
    const [c] = await manualConnector.collect(Object.fromEntries(form));
    added = await saveSignals(supabase, workspace.id, [{
      ...c, factLevel: z.enum(FACT_LEVELS).safeParse(form.get("factLevel")).data,
      publishedOn: isoDate(form.get("publishedOn")),
      companyDocument: normalizeDocument(String(form.get("companyDocument") ?? "")),
      companyDomain: normalizeDomain(String(form.get("companyDomain") ?? "")),
    }]);
  } catch (e) {
    if (e instanceof z.ZodError) problem = e.issues[0]?.message ?? "Dados inválidos.";
    else { console.error(e); problem = "Não foi possível salvar o sinal."; }
  }
  if (problem) return fail(back, problem);
  revalidatePath(back);
  done(back, added ? "Sinal registrado." : "Esse sinal já existia.");
}

export async function importSignals(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const file = form.get("file");
  if (!(file instanceof File) || !file.size) return fail(back, "Escolha um arquivo CSV ou XLSX.");
  if (file.size > 1_000_000) return fail(back, "Arquivo acima de 1 MB.");
  let message = "", problem = "";
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const rows = /\.xlsx$/i.test(file.name) ? await parseXlsx(bytes) : parseCsv(decodeBody(Buffer.from(bytes)));
    const { items, errors } = rowsToSignals(rows);
    const saved = await storeSignals(supabase, workspace.id, items);
    message = `${saved.added} sinal(is) novo(s), ${saved.review} para revisão, ${items.length - saved.added} já existente(s).` +
      (errors.length ? ` ${errors.length} linha(s) recusada(s): ${errors.slice(0, 5).join(" ")}` : "");
  } catch (e) {
    console.error(e);
    problem = e instanceof Error ? e.message.slice(0, 200) : "Não foi possível importar.";
  }
  if (problem) return fail(back, problem);
  revalidatePath(back);
  done(back, message);
}

export async function accept(form: FormData) {
  const { supabase, user, workspace } = await requireContext(COMMERCIAL);
  const id = uuid(form.get("id"));
  if (!id) return fail(back, "Sinal inválido.");
  const companyId = uuid(form.get("company_id"));
  const choice: Choice = companyId ? { companyId } : form.get("new_company") ? "new" : null;
  let result: Accepted | null = null;
  try { result = await acceptSignal(supabase, workspace, user.id, id, choice); }
  catch (e) { console.error(e); }
  if (!result) return fail(back, "Não foi possível aceitar o sinal. Confira se o funil tem etapas configuradas.");
  revalidatePath(back);
  if (result.status === "review") return fail(`${back}?revisar=${id}&empresa=${result.candidateId}`, "Há uma empresa parecida: confirme antes de aceitar.");
  if (result.status === "blocked") return fail(back, "Conta protegida: a oportunidade não foi criada. Fale com a gestão comercial.");
  if (result.status === "gone") return fail(back, "Este sinal já foi aceito ou descartado.");
  done(`/funil/${result.opportunityId}`, "Oportunidade criada a partir do sinal.");
}

const report = (r: Awaited<ReturnType<typeof acceptBatch>>) =>
  `${r.accepted} aceito(s); ${r.review} com empresa parecida (decidir um a um); ${r.blocked} de conta protegida; ` +
  `${r.skipped} fora da situação "novo"; ${r.failed} com erro.`;

export async function acceptSelected(form: FormData) {
  const { supabase, user, workspace } = await requireContext(COMMERCIAL);
  const ids = form.getAll("ids").flatMap((v) => uuid(v) ?? []);
  if (!ids.length) return fail(back, "Marque ao menos um sinal novo.");
  if (ids.length > BATCH_MAX) return fail(back, `Aceite no máximo ${BATCH_MAX} por vez.`);
  const result = await acceptBatch(supabase, workspace, user.id, ids);
  revalidatePath(back);
  done(back, report(result));
}

export async function acceptByCriteria(form: FormData) {
  const { supabase, user, workspace } = await requireContext(COMMERCIAL);
  const min = z.coerce.number().int().min(1).max(100).safeParse(form.get("min_priority") || undefined).data;
  const kind = z.enum(KINDS).safeParse(form.get("kind")).data;
  if (!min) return fail(back, "Informe a prioridade mínima (1 a 100).");
  let q = supabase.from("signals").select("id").eq("workspace_id", workspace.id).eq("status", "new").gte("priority", min);
  if (kind) q = q.eq("kind", kind);
  if (form.get("confirmed")) q = q.eq("fact_level", "confirmed");
  if (form.get("with_source")) q = q.not("source_url", "is", null);
  const { data, error } = await q.order("priority", { ascending: false }).limit(BATCH_MAX);
  if (error) { console.error(error); return fail(back, "Não foi possível selecionar os sinais."); }
  if (!data.length) return fail(back, "Nenhum sinal novo atende a esses critérios.");
  const result = await acceptBatch(supabase, workspace, user.id, data.map((r) => r.id));
  revalidatePath(back);
  done(back, `Critérios (até ${BATCH_MAX}): ${report(result)}`);
}

export async function dismiss(form: FormData) {
  const { supabase, workspace, user } = await requireContext(COMMERCIAL);
  const id = uuid(form.get("id"));
  const reason = z.enum(DISMISS_REASONS).safeParse(form.get("reason")).data;
  const note = String(form.get("note") ?? "").trim().slice(0, 200);
  if (!id) return fail(back, "Sinal inválido.");
  if (!reason) return fail(back, "Escolha o motivo do descarte.");
  let ok = false;
  try { ok = await dismissSignal(supabase, workspace.id, id, note ? `${reason}: ${note}` : reason, user.id); }
  catch (e) { console.error(e); }
  if (!ok) return fail(back, "Não foi possível descartar o sinal.");
  revalidatePath(back);
  done(back, "Sinal descartado.");
}

export async function feedback(form: FormData) {
  const { supabase, workspace, user } = await requireContext(COMMERCIAL);
  const id = uuid(form.get("id"));
  const label = z.enum(FEEDBACK_LABELS).safeParse(form.get("label")).data;
  const note = String(form.get("note") ?? "").trim().slice(0, 200);
  if (!id) return fail(back, "Sinal inválido.");
  if (!label) return fail(back, "Escolha uma avaliação.");
  let ok = false;
  try { ok = await recordFeedback(supabase, workspace.id, id, user.id, label, note || undefined); }
  catch (e) { console.error(e); }
  if (!ok) return fail(back, "Não foi possível registrar a avaliação.");
  revalidatePath(back);
  done(back, "Avaliação registrada.");
}

/**
 * Propõe canal(is) de contato público antes de aceitar o sinal — não cria empresa nem contato no
 * CRM (só na aceitação, via acceptSignal). Usa o mesmo orçamento/reserva de IA das outras buscas.
 */
export async function enrichContact(form: FormData) {
  const { supabase, workspace, user } = await requireContext(COMMERCIAL);
  const id = uuid(form.get("id"));
  if (!id) return fail(back, "Sinal inválido.");
  const signal = await supabase.from("signals").select("company_name,company_domain,city,kind,description,evidence")
    .eq("workspace_id", workspace.id).eq("id", id).maybeSingle();
  if (signal.error || !signal.data) return fail(back, "Sinal não encontrado.");
  const settings = await supabase.from("radar_settings").select("ai_monthly_token_limit").eq("workspace_id", workspace.id).maybeSingle();
  const limit = settings.data?.ai_monthly_token_limit ?? null;
  let outcome;
  try {
    // economy (Haiku) tenta primeiro; standard (Sonnet) só entra se vier vazio/ambíguo — isolado, não muda o padrão do Radar.
    outcome = await discoverContacts({
      economy: searchDeps(workspace.id, { agent: "signal_contact", limit, tier: "economy" }),
      standard: searchDeps(workspace.id, { agent: "signal_contact", limit, tier: "standard" }),
    }, { name: signal.data.company_name, domain: signal.data.company_domain, city: signal.data.city, kind: signal.data.kind,
      storedText: `${signal.data.description ?? ""} ${signal.data.evidence ?? ""}` });
  } catch (e) { console.error(e); return fail(back, "Não foi possível buscar contato agora."); }
  if ("error" in outcome) return fail(back, outcome.error);
  await previewContacts(supabase, workspace.id, id, user.id, outcome.candidates);
  revalidatePath(back);
  done(back, outcome.candidates.length
    ? `${outcome.candidates.length} canal(is) possível(is) encontrado(s) (não verificado).`
    : "Nenhum canal de contato confiável encontrado para esta empresa.");
}

/**
 * Investigação complementar (pedido do dono, 03/01/2027): antes de tratar um sinal promissor como B
 * definitivo, confirma com uma busca extra participação/data/identidade/papel/necessidade/canal.
 * Só registra o texto no histórico — não muda status nem cluster sozinha.
 */
export async function investigate(form: FormData) {
  const { supabase, workspace, user } = await requireContext(COMMERCIAL);
  const id = uuid(form.get("id"));
  if (!id) return fail(back, "Sinal inválido.");
  const signal = await supabase.from("signals").select("company_name,kind,description,occurs_on,city")
    .eq("workspace_id", workspace.id).eq("id", id).maybeSingle();
  if (signal.error || !signal.data) return fail(back, "Sinal não encontrado.");
  const settings = await supabase.from("radar_settings").select("ai_monthly_token_limit").eq("workspace_id", workspace.id).maybeSingle();
  let outcome;
  try {
    outcome = await confirmOccasion(searchDeps(workspace.id, { agent: "signal_confirmation", limit: settings.data?.ai_monthly_token_limit ?? null }),
      { companyName: signal.data.company_name, kind: signal.data.kind, description: signal.data.description,
        occursOn: signal.data.occurs_on, city: signal.data.city });
  } catch (e) { console.error(e); return fail(back, "Não foi possível investigar agora."); }
  if ("error" in outcome) return fail(back, outcome.error);
  await previewConfirmation(supabase, workspace.id, id, user.id, outcome.summary);
  revalidatePath(back);
  done(back, "Investigação complementar registrada no histórico do sinal.");
}

/**
 * Complementa a URL de um achado registrado como "evidência pendente" (pedido do dono, 03/01/2027) —
 * devolve o sinal à revisão normal (needs_review), nunca aceita automaticamente.
 */
export async function completeEvidence(form: FormData) {
  const { supabase, workspace, user } = await requireContext(COMMERCIAL);
  const id = uuid(form.get("id"));
  const url = z.url({ error: "Use um link começando com http ou https." }).safeParse(form.get("url")).data;
  if (!id) return fail(back, "Sinal inválido.");
  if (!url) return fail(back, "Informe uma URL válida.");
  let ok = false;
  try { ok = await completeEvidenceService(supabase, workspace.id, id, user.id, url); }
  catch (e) { console.error(e); }
  if (!ok) return fail(back, "Não foi possível complementar a evidência (sinal não está com evidência pendente).");
  revalidatePath(back);
  done(back, "Evidência complementada: sinal enviado para revisão.");
}

export async function review(form: FormData) {
  const { supabase, workspace, user } = await requireContext(COMMERCIAL);
  const id = uuid(form.get("id"));
  if (!id) return fail(back, "Sinal inválido.");
  const approve = form.get("decision") === "approve";
  let ok = false;
  try { ok = await (approve ? approveReview : flagForReview)(supabase, workspace.id, id, user.id); }
  catch (e) { console.error(e); }
  if (!ok) return fail(back, "Não foi possível alterar a situação do sinal.");
  revalidatePath(back);
  done(back, approve ? "Revisão concluída: o sinal voltou para Novos." : "Sinal enviado para revisão.");
}
