"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { COMMERCIAL, type Role } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import { APPROACH_MAX } from "@/modules/crm/approach";
import { isProtected, upsertCompany } from "@/modules/crm/service";
import { COLLECTABLE, runSource } from "@/modules/radar/collect";
import { MAX_IMPORT, parseCsv, rowsToExhibitors } from "@/modules/radar/csv";
import { parseXlsx } from "@/lib/xlsx";
import { addParticipation, emptyStats, ingestExhibitors, loadCandidates, recalcDeadlines, saveOpportunity, upsertEvent, type EventRow, type Scope, type Stats } from "@/modules/radar/ingest";
import { normalizeDocument, normalizeDomain } from "@/modules/radar/match";
import { checkUrl, decodeBody } from "@/modules/radar/net";
import { parseList, type EventInput, type ExhibitorInput, type SourceConfig } from "@/modules/radar/parsers";
import { httpUrl, isoDate } from "@/modules/radar/text";
import { summary } from "./summary";

const MANAGERS: Role[] = ["owner", "commercial_manager"];
const EVENT_COLS = "id,name,edition,starts_on,ends_on,url,list_status";
const text = (f: FormData, k: string) => String(f.get(k) ?? "").trim().slice(0, 2000);
const uuid = (f: FormData, k: string) => z.uuid().safeParse(f.get(k)).data ?? null;

async function scope() {
  const { supabase, user, workspace } = await requireContext(COMMERCIAL);
  const s: Scope = { db: supabase, workspaceId: workspace.id, timezone: workspace.timezone,
    rules: workspace.commercial_rules, ownerId: user.id };
  return s;
}

export async function saveSource(form: FormData) {
  const { supabase, workspace } = await requireContext(MANAGERS);
  const id = uuid(form, "id");
  const back = id ? `/radar/fontes/${id}` : "/radar/fontes";
  const kind = z.enum(["feed", "api", "public_list", "manual", "import"]).safeParse(text(form, "kind")).data;
  const name = text(form, "name");
  const rawUrl = text(form, "url"), rawTerms = text(form, "terms_url");
  const url = httpUrl(rawUrl), termsUrl = httpUrl(rawTerms);
  const hours = Number(text(form, "frequency_hours") || 24);
  if (!kind || name.length < 3) fail(back, "Informe nome e tipo da fonte.");
  if ((rawUrl && !url) || (rawTerms && !termsUrl)) fail(back, "Use links começando com http ou https.");
  if (!Number.isInteger(hours) || hours < 1 || hours > 8760) fail(back, "Frequência inválida.");

  let config: SourceConfig = {};
  let problem = "";
  try {
    const parsed: unknown = JSON.parse(text(form, "config") || "{}");
    config = z.record(z.string(), z.unknown()).parse(parsed) as SourceConfig;
  } catch { problem = "A configuração precisa ser um objeto JSON válido."; }
  config.next_step = text(form, "next_step") || undefined;
  const allowed = form.get("collection_allowed") === "on";
  if (allowed && !problem) {
    if (!(COLLECTABLE as readonly string[]).includes(kind!)) problem = "Este tipo de fonte não tem coleta automática.";
    else if (!url || !termsUrl) problem = "Para ligar a coleta, informe a URL e o link dos termos conferidos.";
    else try {
      checkUrl(url);
      if (kind === "public_list") {
        if (!config.event?.name) problem = 'Informe "event.name" na configuração da lista.';
        else parseList("", config, url);
      }
    } catch (e) { problem = e instanceof Error ? e.message : "Configuração inválida."; }
  }
  for (const key of ["startsOn", "endsOn"] as const) {
    const value = config.event?.[key];
    if (!value) continue;
    const iso = isoDate(value);
    if (iso) config.event![key] = iso;
    else problem ||= `Data inválida em event.${key}. Use AAAA-MM-DD.`;
  }
  if (problem) fail(back, problem);

  const row = {
    name, kind, url, terms_url: termsUrl, collection_allowed: allowed, segment: text(form, "segment") || null,
    region: text(form, "region") || null, frequency_hours: hours, config,
    health: "never_run", last_error: null, next_run_at: null,
  };
  const { data, error } = id
    ? await supabase.from("event_sources").update(row).eq("workspace_id", workspace.id).eq("id", id).select("id")
    : await supabase.from("event_sources").insert({ ...row, workspace_id: workspace.id }).select("id");
  if (error || !data?.length) fail(back, "Não foi possível salvar a fonte.");
  revalidatePath("/radar/fontes");
  done(`/radar/fontes/${data![0].id}`, "Fonte salva.");
}

export async function runNow(form: FormData) {
  const { user, workspace } = await requireContext(COMMERCIAL);
  const id = uuid(form, "id");
  if (!id) fail("/radar/fontes", "Fonte inválida.");
  const back = `/radar/fontes/${id}`;
  let result: Awaited<ReturnType<typeof runSource>>;
  try { result = await runSource(adminClient(), workspace.id, id!, user.id); }
  catch (e) { result = { status: "error", message: e instanceof Error ? e.message : "Falha na coleta." }; }
  revalidatePath(back);
  if (result.status !== "ok") fail(back, result.message);
  done(back, result.stats ? summary(result.stats) : result.message);
}

/** Evento escolhido na lista ou descrito no formulário. */
async function eventFrom(s: Scope, form: FormData, back: string, stats: Stats): Promise<EventRow> {
  const id = uuid(form, "event_id");
  if (id) {
    const { data } = await s.db.from("events").select(EVENT_COLS).eq("workspace_id", s.workspaceId).eq("id", id).maybeSingle();
    if (!data) fail(back, "Evento não encontrado.");
    return data as EventRow;
  }
  const event = readEvent(form, "event_");
  if (event.name.length < 3) fail(back, "Escolha um evento ou informe o nome do novo.");
  return upsertEvent(s, event, stats);
}

function readEvent(form: FormData, prefix = ""): EventInput {
  const get = (k: string) => text(form, prefix + k) || null;
  return {
    name: get("name") ?? "", organizer: get("organizer"), city: get("city"), state: get("state"), segment: get("segment"),
    startsOn: isoDate(get("starts_on")), endsOn: isoDate(get("ends_on")), url: httpUrl(get("url")), publishedAt: isoDate(get("published_at")),
  };
}

export async function saveEvent(form: FormData) {
  const s = await scope();
  const id = uuid(form, "id");
  const back = id ? `/radar/eventos/${id}` : "/radar";
  const e = readEvent(form);
  if (e.name.length < 3) fail(back, "Informe o nome do evento.");
  if (e.startsOn && e.endsOn && e.endsOn < e.startsOn) fail(back, "A data final é anterior à inicial.");
  if (!id) done(`/radar/eventos/${(await upsertEvent(s, e)).id}`, "Evento registrado.");
  const { data: old } = await s.db.from("events").select("starts_on").eq("workspace_id", s.workspaceId).eq("id", id!).maybeSingle();
  if (!old) fail(back, "Evento não encontrado.");
  const now = new Date().toISOString();
  const status = z.enum(["unknown", "not_published", "published"]).catch("unknown").parse(text(form, "list_status"));
  const changed = old!.starts_on !== (e.startsOn ?? null);
  const { error } = await s.db.from("events").update({
    name: e.name, organizer: e.organizer, city: e.city, state: e.state, segment: e.segment, starts_on: e.startsOn,
    ends_on: e.endsOn, url: e.url, published_at: e.publishedAt, list_status: status, verified_at: now,
    ...(changed && old!.starts_on ? { date_changed_at: now } : {}),
  }).eq("workspace_id", s.workspaceId).eq("id", id!);
  if (error) fail(back, "Não foi possível salvar o evento.");
  if (changed) await recalcDeadlines(s, { id: id!, starts_on: e.startsOn ?? null });
  revalidatePath(back);
  done(back, changed ? "Evento salvo e prazos recalculados." : "Evento salvo.");
}

export async function saveApproachText(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const id = uuid(form, "id");
  if (!id) fail("/radar", "Evento não encontrado.");
  const back = `/radar/eventos/${id}`;
  // O textarea envia CRLF; normalize antes de contar. Sem text(), que cortaria o excesso em silêncio.
  const message = String(form.get("approach_text") ?? "").replace(/\r\n/g, "\n").trim();
  if (message.length > APPROACH_MAX) fail(back, `A mensagem passa de ${APPROACH_MAX} caracteres.`);
  const { data, error } = await supabase.from("events").update({ approach_text: message || null })
    .eq("workspace_id", workspace.id).eq("id", id!).select("id");
  if (error || !data?.length) fail(back, "Não foi possível salvar a mensagem.");
  revalidatePath(back);
  revalidatePath("/vendas");
  done(back, message ? "Mensagem salva." : "Mensagem padrão restaurada.");
}

export async function createFromParticipation(form: FormData) {
  const s = await scope();
  const eventId = uuid(form, "event_id"), companyId = uuid(form, "company_id");
  if (!eventId || !companyId) fail("/radar", "Participação não encontrada.");
  const back = `/radar/eventos/${eventId}`;
  const [event, company, part] = await Promise.all([
    s.db.from("events").select(EVENT_COLS).eq("workspace_id", s.workspaceId).eq("id", eventId!).maybeSingle(),
    s.db.from("companies").select("name").eq("workspace_id", s.workspaceId).eq("id", companyId!).maybeSingle(),
    s.db.from("participations").select("evidence_url").eq("workspace_id", s.workspaceId).eq("event_id", eventId!).eq("company_id", companyId!).maybeSingle(),
  ]);
  if (!event.data || !company.data || !part.data) fail(back, "Participação não encontrada.");
  const result = await saveOpportunity(s, event.data as EventRow, companyId!, company.data!.name, part.data!.evidence_url, emptyStats());
  if (result.blocked) fail(back, "Conta protegida: a oportunidade não foi criada. Fale com a gestão comercial.");
  else done(back, result.created ? "Oportunidade criada." : "A oportunidade já existia.");
}

/** Pesquisa manual: vincula a URL encontrada à empresa e ao evento. */
export async function saveResearch(form: FormData) {
  const s = await scope();
  const back = "/radar/pesquisa";
  const company = text(form, "company"), evidence = httpUrl(text(form, "evidence_url"));
  if (company.length < 2 || !evidence) fail(back, "Informe a empresa e o link (http ou https) da evidência.");
  const stats = emptyStats();
  const event = await eventFrom(s, form, back, stats);
  await ingestExhibitors(s, event, [{ company, evidenceUrl: evidence, document: text(form, "document"),
    domain: text(form, "domain"), booth: text(form, "booth"), role: text(form, "role") }], stats);
  if (stats.errors) fail(back, "Não foi possível salvar. Confira os dados e o funil configurado.");
  if (stats.reviews) done("/radar/revisoes", "Há uma empresa parecida: confirme antes de salvar a oportunidade.");
  if (stats.blocked) fail(back, "Participação registrada. Conta protegida: a oportunidade não foi criada.");
  done(`/radar/eventos/${event.id}`, summary(stats));
}

export type Preview = { items?: ExhibitorInput[]; errors?: string[]; error?: string };

export async function previewImport(_: Preview, form: FormData): Promise<Preview> {
  await requireContext(COMMERCIAL);
  const file = form.get("file");
  if (!(file instanceof File) || !file.size) return { error: "Escolha um arquivo CSV." };
  if (file.size > 1_000_000) return { error: "Arquivo acima de 1 MB." };
  try {
    const bytes = Buffer.from(await file.arrayBuffer());
    const rows = /\.xlsx$/i.test(file.name) ? await parseXlsx(bytes) : parseCsv(decodeBody(bytes));
    return rowsToExhibitors(rows);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Arquivo inválido." };
  }
}

const field = z.string().max(2000).nullish();
const items = z.array(z.object({ company: z.string().min(1).max(300), document: field, domain: field, booth: field, role: field, evidenceUrl: field })).max(MAX_IMPORT);

export async function confirmImport(form: FormData) {
  const s = await scope();
  const back = "/radar/importar";
  let raw: unknown;
  try { raw = JSON.parse(String(form.get("items"))); } catch { raw = null; }
  const parsed = items.safeParse(raw);
  if (!parsed.success || !parsed.data.length) fail(back, "Envie o arquivo novamente.");
  const stats = emptyStats();
  const event = await eventFrom(s, form, back, stats);
  const fallback = httpUrl(text(form, "evidence_url"));
  await ingestExhibitors(s, event, parsed.data!.map((x) => ({ ...x, evidenceUrl: httpUrl(x.evidenceUrl) ?? fallback })), stats,
    form.get("official_list") === "on");
  done(`/radar/eventos/${event.id}`, summary(stats));
}

export async function resolveReview(form: FormData) {
  const s = await scope();
  const back = "/radar/revisoes";
  const decision = z.enum(["merged", "distinct"]).safeParse(form.get("decision")).data;
  const id = uuid(form, "id");
  if (!decision || !id) fail(back, "Revisão inválida.");
  const { data: review } = await s.db.from("match_reviews").select("id,incoming,candidate_id,event_id")
    .eq("workspace_id", s.workspaceId).eq("id", id!).eq("status", "pending").maybeSingle();
  if (!review) fail(back, "Revisão não encontrada ou já resolvida.");
  const incoming = review!.incoming as ExhibitorInput;
  const candidates = await loadCandidates(s);
  const candidate = candidates.find((c) => c.id === review!.candidate_id);
  if (!candidate) fail(back, "Cadastro candidato não encontrado.");
  let companyId = candidate!.id, companyName = candidate!.name;

  if (decision === "merged") {
    if (candidate!.name !== incoming.company && !candidate!.aliases.includes(incoming.company)) {
      const { data, error } = await s.db.from("companies").update({ aliases: [...candidate!.aliases, incoming.company] })
        .eq("workspace_id", s.workspaceId).eq("id", companyId).select("id");
      if (error || !data?.length) fail(back, "Não foi possível unir os cadastros.");
    }
  } else {
    // Empresa distinta: identificadores já usados por outro cadastro não são repetidos.
    let document = normalizeDocument(incoming.document), domain = normalizeDomain(incoming.domain);
    if (document && candidates.some((c) => c.document === document)) document = null;
    if (domain && candidates.some((c) => normalizeDomain(c.domain) === domain)) domain = null;
    if (document || domain) companyId = (await upsertCompany(s.db, s.workspaceId, { name: incoming.company, document, domain })).id;
    else {
      const { data, error } = await s.db.from("companies").insert({ workspace_id: s.workspaceId, name: incoming.company }).select("id").single();
      if (error) fail(back, "Não foi possível criar a empresa.");
      companyId = data!.id;
    }
    companyName = incoming.company;
  }

  let blocked = false;
  if (review!.event_id) {
    const { data: event } = await s.db.from("events").select(EVENT_COLS)
      .eq("workspace_id", s.workspaceId).eq("id", review!.event_id).maybeSingle();
    if (event) {
      await addParticipation(s, event as EventRow, companyId, companyName, incoming, emptyStats());
      blocked = await isProtected(s.db, s.workspaceId, companyId);
    }
  }
  await s.db.from("match_reviews").update({ status: decision, incoming: { ...incoming, resolved_company_id: companyId } })
    .eq("workspace_id", s.workspaceId).eq("id", review!.id);
  revalidatePath(back);
  done(back, blocked ? "Revisão salva. Conta protegida: nenhuma oportunidade nova." : "Revisão salva.");
}
