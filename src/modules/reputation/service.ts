/**
 * Inbox de feedback: entrada manual, CSV de fontes autorizadas ou API do Google (google-reviews.ts), vínculo
 * só por identificador exato, resposta com aprovação e tarefa com prazo. Este módulo não publica nada.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { sha256 } from "@/lib/crypto";
import { phoneE164 } from "@/lib/format";
import { UNAVAILABLE } from "@/modules/marketing/brand";
import { deliveriesFor } from "@/modules/marketing/deliveries";
import { parseCsv } from "@/modules/radar/csv";
import { fetchAll } from "@/modules/reports/fetch";
import { missingTable } from "@/modules/seasonal/due";
import { CATEGORIES, classifyFeedback, hasPersonalData, replyProblem, SENTIMENT, SLA_HOURS, SOURCES, URGENCY, type Category, type Source } from "./rules";

export const REMOVED_TEXT = "[removido]";

export type FeedbackRow = {
  id: string; source: Source; entry: string; received_on: string; rating: number | null; author_label: string | null; body: string;
  contact_id: string | null; opportunity_id: string | null; product_id: string | null; category: Category;
  sentiment: keyof typeof SENTIMENT; urgency: keyof typeof URGENCY; confidence: "low" | "medium" | "high"; classified_by: string;
  status: "new" | "in_progress" | "resolved" | "removed"; task_id: string | null; assignee_id: string | null; due_at: string | null;
  resolution_note: string | null; lesson: string | null; testimonial_consent_note: string | null;
};
const COLS = "id,source,entry,received_on,rating,author_label,body,contact_id,opportunity_id,product_id,category,sentiment,urgency,confidence,classified_by,status,task_id,assignee_id,due_at,resolution_note,lesson,testimonial_consent_note";

export type Entry = {
  source: string; received_on: string; rating?: string | number | null; author?: string | null; body: string;
  external_ref?: string | null; email?: string | null; phone?: string | null; order_id?: string | null; product_code?: string | null;
  /** Escolhido na tela; conferido na operação. */
  product_id?: string | null;
};
const entrySchema = z.object({
  source: z.enum(Object.keys(SOURCES) as [Source]), received_on: z.string().date(),
  rating: z.number().int().min(1).max(5).nullable(), body: z.string().min(1).max(4000),
  author: z.string().max(160).nullable(), external_ref: z.string().max(400).nullable(),
});

/** Só vincula quando o identificador aponta para exatamente um cadastro. Nome nunca vincula. */
async function links(db: SupabaseClient, ws: string, e: Entry) {
  const one = async (table: string, column: string, value: string) => {
    const { data } = await db.from(table).select("id").eq("workspace_id", ws).eq(column, value).limit(2);
    return data?.length === 1 ? (data[0] as { id: string }).id : null;
  };
  const email = e.email?.trim().toLowerCase(), phone = e.phone ? phoneE164(e.phone) : null;
  const order = e.order_id?.trim(), code = e.product_code?.trim();
  const contact_id = (email ? await one("contacts", "email", email) : null) ?? (phone ? await one("contacts", "phone", phone) : null);
  let opportunity_id = order && z.string().uuid().safeParse(order).success ? await one("opportunities", "id", order) : null;
  if (contact_id && opportunity_id) {
    // Pedido de outro contato: os identificadores se contradizem, então o pedido não é vinculado.
    const { data } = await db.from("opportunities").select("contact_id").eq("workspace_id", ws).eq("id", opportunity_id).maybeSingle();
    const owner = (data as { contact_id: string | null } | null)?.contact_id;
    if (owner && owner !== contact_id) opportunity_id = null;
  }
  return {
    contact_id,
    opportunity_id,
    product_id: e.product_id && z.string().uuid().safeParse(e.product_id).success ? await one("products", "id", e.product_id)
      : code ? await one("products", "code", code) : null,
  };
}

/** `remoteId`: ID do provedor usado na deduplicação (o mesmo da coluna ID do CSV). */
export async function addFeedback(db: SupabaseClient, ws: string, userId: string | null, e: Entry, entry: "manual" | "csv" | "api", today: string,
  remoteId?: string) {
  const raw = String(e.rating ?? "").trim();
  const parsed = entrySchema.safeParse({
    source: e.source, received_on: e.received_on, rating: raw ? Number(raw.replace(",", ".")) : null, body: e.body.trim(),
    author: e.author?.trim() || null, external_ref: e.external_ref?.trim() || null,
  });
  if (!parsed.success) return { error: "Confira fonte, data (AAAA-MM-DD), nota de 1 a 5 e o texto." };
  const v = parsed.data;
  if (v.received_on > today) return { error: "A data não pode ser futura." };
  const dedupe_key = sha256([v.source, remoteId ?? v.external_ref ?? [v.received_on, v.author?.toLowerCase() ?? "", v.body.toLowerCase().replace(/\s+/g, " ")].join("|")].join("|"));
  const { data, error } = await db.from("feedback_items").insert({
    workspace_id: ws, source: v.source, entry, external_ref: v.external_ref, dedupe_key, received_on: v.received_on,
    rating: v.rating, author_label: v.author, body: v.body, ...await links(db, ws, e), ...classifyFeedback(v.body, v.rating),
    created_by: userId,
  }).select("id").single();
  if (error) {
    if (error.code === "23505") return { duplicate: true as const };
    return { error: missingTable(error) ? UNAVAILABLE : "Não foi possível salvar o feedback." };
  }
  return { id: (data as { id: string }).id };
}

export const MAX_ROWS = 300;
const HEADERS: Record<Exclude<keyof Entry, "source" | "product_id">, string[]> = {
  received_on: ["data", "date"], rating: ["nota", "avaliacao", "estrelas", "rating"], author: ["autor", "nome", "cliente"],
  body: ["texto", "comentario", "mensagem", "feedback"], external_ref: ["id", "referencia", "codigo externo"],
  email: ["email", "e-mail"], phone: ["telefone", "whatsapp"], order_id: ["pedido", "oportunidade"], product_code: ["codigo do produto", "produto"],
};
const isoDate = (v: string) => v.replace(/^(\d{2})\/(\d{2})\/(\d{4})$/, "$3-$2-$1");

export async function importCsv(db: SupabaseClient, ws: string, userId: string, source: string, text: string, today: string) {
  if (!(source in SOURCES)) return { error: "Escolha a fonte." };
  let rows: string[][];
  try { rows = parseCsv(text); } catch (e) { return { error: (e as Error).message }; }
  const [head, ...body] = rows;
  if (!head) return { error: "Arquivo vazio." };
  const names = head.map((h) => h.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase());
  const col = Object.fromEntries(Object.entries(HEADERS).map(([k, alts]) => [k, names.findIndex((n) => alts.includes(n))])) as Record<keyof typeof HEADERS, number>;
  if (col.body < 0 || col.received_on < 0) return { error: "Inclua as colunas Data e Texto." };
  if (body.length > MAX_ROWS) return { error: `Importe no máximo ${MAX_ROWS} linhas por vez.` };
  let added = 0, duplicates = 0;
  const errors: string[] = [];
  for (const [i, r] of body.entries()) {
    const get = (k: keyof typeof HEADERS) => (r[col[k]] ?? "").trim();
    const res = await addFeedback(db, ws, userId, {
      source, received_on: isoDate(get("received_on")), rating: get("rating"), author: get("author"), body: get("body"),
      external_ref: get("external_ref"), email: get("email"), phone: get("phone"), order_id: get("order_id"), product_code: get("product_code"),
    }, "csv", today);
    if ("error" in res) {
      if (res.error === UNAVAILABLE) return { error: UNAVAILABLE };
      errors.push(`Linha ${i + 2}: ${res.error}`);
    } else if ("duplicate" in res) duplicates++;
    else added++;
  }
  return { added, duplicates, errors };
}

export async function loadInbox(db: SupabaseClient, ws: string, status?: string) {
  let q = db.from("feedback_items").select(COLS).eq("workspace_id", ws);
  q = status ? q.eq("status", status) : q.neq("status", "removed");
  const { data, error } = await q.order("received_on", { ascending: false }).limit(100);
  if (error) {
    if (missingTable(error)) return { available: false, rows: [] as FeedbackRow[] };
    throw new Error(error.message);
  }
  return { available: true, rows: data as unknown as FeedbackRow[] };
}

export async function loadFeedback(db: SupabaseClient, ws: string, id: string) {
  const { data, error } = await db.from("feedback_items").select(COLS).eq("workspace_id", ws).eq("id", id).maybeSingle();
  if (error && !missingTable(error)) throw new Error(error.message);
  return (data ?? null) as unknown as FeedbackRow | null;
}

/** Causas possíveis que se repetem: 3 ou mais relatos negativos ou mistos da mesma categoria em 90 dias. */
export async function patterns(db: SupabaseClient, ws: string, today: string) {
  const since = new Date(Date.parse(`${today}T12:00:00Z`) - 90 * 86_400_000).toISOString().slice(0, 10);
  const rows = await fetchAll<{ category: Category }>((a, b) => db.from("feedback_items").select("id,category").eq("workspace_id", ws)
    .gte("received_on", since).in("sentiment", ["negative", "mixed"]).neq("status", "removed").order("id").range(a, b));
  return (Object.keys(CATEGORIES) as Category[]).map((category) => ({ category, count: rows.filter((r) => r.category === category).length }))
    .filter((p) => p.count >= 3).sort((a, b) => b.count - a.count);
}

export async function reclassify(db: SupabaseClient, ws: string, id: string, input: { category: string; sentiment: string; urgency: string }) {
  if (!(input.category in CATEGORIES) || !(input.sentiment in SENTIMENT) || !(input.urgency in URGENCY)) return { error: "Classificação inválida." };
  const { data } = await db.from("feedback_items").update({ ...input, classified_by: "human", confidence: "high" })
    .eq("workspace_id", ws).eq("id", id).neq("status", "removed").select("id");
  return data?.length ? { ok: true as const } : { error: "Feedback não encontrado." };
}

/** Tarefa de resolução com prazo pela urgência. Uma por feedback; o título não leva dado pessoal. */
export async function openTask(db: SupabaseClient, ws: string, id: string, assigneeId: string | null, now = new Date()) {
  const f = await loadFeedback(db, ws, id);
  if (!f || f.status === "removed" || f.status === "resolved") return { error: "Feedback não está em aberto." };
  if (assigneeId) {
    const m = await db.from("memberships").select("user_id").eq("workspace_id", ws).eq("user_id", assigneeId).limit(1);
    if (!m.data?.length) return { error: "Responsável não faz parte da operação." };
  }
  const due = new Date(now.getTime() + SLA_HOURS[f.urgency] * 3_600_000).toISOString();
  if (!f.task_id) {
    const dedupe = `feedback:${id}`;
    const made = await db.from("tasks").insert({
      workspace_id: ws, title: `Resolver feedback: ${CATEGORIES[f.category].toLowerCase()}`, due_at: due,
      assignee_id: assigneeId, opportunity_id: f.opportunity_id, dedupe_key: dedupe,
    }).select("id").single();
    const task = made.error?.code === "23505"
      ? await db.from("tasks").select("id").eq("workspace_id", ws).eq("dedupe_key", dedupe).single() : made;
    if (task.error) return { error: "Não foi possível criar a tarefa." };
    await db.from("feedback_items").update({ task_id: (task.data as { id: string }).id, due_at: due, assignee_id: assigneeId, status: "in_progress" })
      .eq("workspace_id", ws).eq("id", id);
  } else {
    // Troca de responsável: o prazo original não recomeça.
    await db.from("tasks").update({ assignee_id: assigneeId }).eq("workspace_id", ws).eq("id", f.task_id);
    await db.from("feedback_items").update({ assignee_id: assigneeId }).eq("workspace_id", ws).eq("id", id);
  }
  return { ok: true as const };
}

export async function resolve(db: SupabaseClient, ws: string, id: string, note: string, lesson: string, now = new Date()) {
  if (note.trim().length < 3) return { error: "Descreva o que foi feito." };
  const { data } = await db.from("feedback_items")
    .update({ status: "resolved", resolution_note: note.trim().slice(0, 2000), lesson: lesson.trim().slice(0, 2000) || null, resolved_at: now.toISOString() })
    .eq("workspace_id", ws).eq("id", id).in("status", ["new", "in_progress"]).select("task_id");
  if (!data?.length) return { error: "Feedback não está em aberto." };
  const task = (data[0] as { task_id: string | null }).task_id;
  if (task) await db.from("tasks").update({ done_at: now.toISOString() }).eq("workspace_id", ws).eq("id", task);
  return { ok: true as const };
}

// ---------------------------------------------------------------- depoimentos
export type Testimonial = { id: string; quote: string; name: string };
const NEEDS_0057 = "Aplique a migração 0057 para usar depoimentos no site.";

/**
 * Libera um trecho para o site. Exige consentimento registrado, trecho literal do que o cliente escreveu
 * e nenhum dado de contato. Substitui a liberação anterior do mesmo feedback.
 */
export async function authorizeTestimonial(db: SupabaseClient, ws: string, userId: string, feedbackId: string,
  input: { quote: string; name: string; consent: string; confirmed: boolean }) {
  const quote = input.quote.trim(), name = input.name.trim().slice(0, 80), consent = input.consent.trim().slice(0, 500);
  if (!input.confirmed || consent.length < 3) return { error: "Registre o consentimento (quem, quando, como) e confirme que ele existe." };
  if (!quote || quote.length > 600) return { error: "Informe um trecho de até 600 caracteres." };
  if (hasPersonalData(`${quote} ${name}`)) return { error: "O trecho ou o nome traz e-mail, telefone ou documento." };
  const f = await loadFeedback(db, ws, feedbackId);
  if (!f || f.status === "removed") return { error: "Feedback não encontrado." };
  if (!f.body.includes(quote)) return { error: "O depoimento precisa ser um trecho literal do que o cliente escreveu." };
  const revoked = await revokeTestimonials(db, ws, [feedbackId]);
  if (!revoked) return { error: NEEDS_0057 };
  const { error } = await db.from("feedback_testimonials").insert({
    workspace_id: ws, feedback_id: feedbackId, quote, display_name: name, consent_note: consent, authorized_by: userId,
  });
  return error ? { error: "Não foi possível salvar o depoimento." } : { ok: true as const };
}

/** Tira do ar na hora. false = migração 0057 não aplicada. */
export async function revokeTestimonials(db: SupabaseClient, ws: string, feedbackIds: string[], now = new Date()) {
  if (!feedbackIds.length) return true;
  const { error } = await db.from("feedback_testimonials").update({ revoked_at: now.toISOString() })
    .eq("workspace_id", ws).in("feedback_id", feedbackIds).is("revoked_at", null);
  if (error && !missingTable(error)) throw new Error(error.message);
  return !error;
}

/**
 * Só o que pode ser público (trecho e nome autorizado), sem revogados. Exige cliente service_role.
 * Com `ids`, na ordem escolhida. null = migração 0057 não aplicada.
 */
export async function publicTestimonials(db: SupabaseClient, ws: string, ids?: string[]): Promise<Testimonial[] | null> {
  if (ids && !ids.length) return [];
  let q = db.from("feedback_testimonials").select("id,quote,display_name").eq("workspace_id", ws).is("revoked_at", null);
  if (ids) q = q.in("id", ids);
  const { data, error } = await q.order("authorized_at", { ascending: false }).limit(200);
  if (error) {
    if (missingTable(error)) return null;
    throw new Error(error.message);
  }
  const rows = (data as { id: string; quote: string; display_name: string }[]).map((r) => ({ id: r.id, quote: r.quote, name: r.display_name }));
  return ids ? ids.flatMap((id) => rows.find((r) => r.id === id) ?? []) : rows;
}

export async function testimonialOf(db: SupabaseClient, ws: string, feedbackId: string) {
  const { data, error } = await db.from("feedback_testimonials").select("quote,display_name,consent_note,authorized_at")
    .eq("workspace_id", ws).eq("feedback_id", feedbackId).is("revoked_at", null).maybeSingle();
  if (error) {
    if (missingTable(error)) return null;
    throw new Error(error.message);
  }
  return { row: data as { quote: string; display_name: string; consent_note: string; authorized_at: string } | null };
}

/** Revogação ou pedido de retirada: apaga o conteúdo e o que identifica, mantém a contagem e a deduplicação. */
export async function removeContent(db: SupabaseClient, ws: string, ids: string[]) {
  if (!ids.length) return;
  const must = (r: { error: { message: string } | null }) => { if (r.error) throw new Error(r.error.message); };
  const { data } = await db.from("feedback_items").select("task_id").eq("workspace_id", ws).in("id", ids);
  const tasks = ((data ?? []) as { task_id: string | null }[]).flatMap((t) => t.task_id ?? []);
  if (tasks.length) must(await db.from("tasks").update({ done_at: new Date().toISOString() }).eq("workspace_id", ws).in("id", tasks).is("done_at", null));
  must(await db.from("feedback_items").update({
    status: "removed", author_label: null, body: REMOVED_TEXT, external_ref: null, contact_id: null,
    resolution_note: null, lesson: null, testimonial_consent_note: null,
  }).eq("workspace_id", ws).in("id", ids));
  must(await db.from("feedback_replies").update({
    status: "discarded", body: REMOVED_TEXT, published_url: null, approved_hash: null,
  }).eq("workspace_id", ws).in("feedback_id", ids));
  if (await revokeTestimonials(db, ws, ids)) {
    must(await db.from("feedback_testimonials").update({ quote: REMOVED_TEXT, display_name: "", consent_note: REMOVED_TEXT })
      .eq("workspace_id", ws).in("feedback_id", ids));
  }
}

// ---------------------------------------------------------------- respostas
export type Reply = { id: string; feedback_id: string; body: string; status: "draft" | "approved" | "published" | "discarded"; published_url: string | null; published_at: string | null };
export const REPLY_STATUS = { draft: "Rascunho (não publicado)", approved: "Aprovada, aguardando publicação", published: "Publicada manualmente (informado)", discarded: "Descartada" } as const;

export async function loadReplies(db: SupabaseClient, ws: string, feedbackId: string) {
  const { data, error } = await db.from("feedback_replies").select("id,feedback_id,body,status,published_url,published_at")
    .eq("workspace_id", ws).eq("feedback_id", feedbackId).order("created_at", { ascending: false }).limit(20);
  if (error) throw new Error(error.message);
  return data as unknown as Reply[];
}
const loadReply = async (db: SupabaseClient, ws: string, id: string) => (await db.from("feedback_replies")
  .select("id,feedback_id,body,status,approved_hash").eq("workspace_id", ws).eq("id", id).maybeSingle()).data as
  { id: string; feedback_id: string; body: string; status: Reply["status"]; approved_hash: string | null } | null;

/** Cria o rascunho (sem id) ou edita. Editar derruba a aprovação; o que já foi publicado não muda. */
export async function saveReply(db: SupabaseClient, ws: string, userId: string, feedbackId: string, body: string, replyId?: string) {
  const text = body.trim().slice(0, 2000);
  if (!text) return { error: "Escreva a resposta." };
  const f = await loadFeedback(db, ws, feedbackId);
  if (!f || f.status === "removed") return { error: "Feedback não encontrado." };
  if (!replyId) {
    const { data, error } = await db.from("feedback_replies").insert({ workspace_id: ws, feedback_id: feedbackId, body: text, created_by: userId }).select("id").single();
    return error ? { error: "Não foi possível salvar." } : { id: (data as { id: string }).id };
  }
  const api = await deliveriesFor(db, ws, "reply_id", [replyId]);
  if (api.rows.some((d) => ["sending", "uncertain", "pending_review"].includes(d.state))) {
    return { error: "Há um envio por API sem confirmação. Confira o resultado antes de editar." };
  }
  if (api.rows.some((d) => d.state === "approved")) {
    const off = await db.from("social_deliveries").update({ state: "revoked", error: "O texto foi editado." })
      .eq("workspace_id", ws).eq("reply_id", replyId).eq("state", "approved");
    if (off.error) throw new Error(off.error.message);
  }
  const { data } = await db.from("feedback_replies").update({ body: text, status: "draft", approved_hash: null, approved_by: null, approved_at: null })
    .eq("workspace_id", ws).eq("id", replyId).eq("feedback_id", feedbackId).in("status", ["draft", "approved"]).select("id");
  return data?.length ? { id: replyId } : { error: "Esta resposta não pode mais ser editada." };
}

export async function approveReply(db: SupabaseClient, ws: string, userId: string, replyId: string, now = new Date()) {
  const r = await loadReply(db, ws, replyId);
  if (r?.status !== "draft") return { error: "Só rascunho é aprovado." };
  const f = await loadFeedback(db, ws, r.feedback_id);
  const problem = replyProblem(r.body, f?.author_label ?? null);
  if (problem) return { error: problem };
  const { data } = await db.from("feedback_replies").update({ status: "approved", approved_hash: sha256(r.body), approved_by: userId, approved_at: now.toISOString() })
    .eq("workspace_id", ws).eq("id", replyId).eq("status", "draft").eq("body", r.body).select("id");
  return data?.length ? { ok: true as const } : { error: "A resposta mudou; recarregue a página." };
}

/** Registro da publicação feita pela pessoa na conta própria. O Radar não confirma no provedor. */
export async function markReplyPublished(db: SupabaseClient, ws: string, userId: string, replyId: string, url: string, now = new Date()) {
  // Confere tudo antes de retirar a autorização de envio por API.
  const link = url.trim();
  if (link && !/^https?:\/\/\S+$/i.test(link)) return { error: "Endereço inválido." };
  const r = await loadReply(db, ws, replyId);
  if (r?.status !== "approved" || r.approved_hash !== sha256(r.body)) return { error: "Só a resposta aprovada, sem alterações, é registrada como publicada." };
  const api = await deliveriesFor(db, ws, "reply_id", [replyId]);
  if (api.rows.some((d) => d.state === "sending")) return { error: "O envio por API está em andamento. Aguarde o resultado." };
  if (api.rows.some((d) => d.state === "approved" || d.state === "uncertain")) {
    const off = await db.from("social_deliveries").update({ state: "revoked", error: "Publicação registrada manualmente." })
      .eq("workspace_id", ws).eq("reply_id", replyId).in("state", ["approved", "uncertain"]).select("id");
    if (off.error) throw new Error(off.error.message);
    if (!off.data?.length) return { error: "O envio por API acabou de começar. Aguarde o resultado." };
  }
  const { data } = await db.from("feedback_replies").update({ status: "published", published_url: link || null, published_by: userId, published_at: now.toISOString() })
    .eq("workspace_id", ws).eq("id", replyId).eq("status", "approved").eq("approved_hash", r.approved_hash).select("id");
  return data?.length ? { ok: true as const } : { error: "A resposta mudou; recarregue a página." };
}
