/**
 * Direitos do titular (contato): exportar, corrigir e anonimizar, sempre a pedido do proprietário.
 * A supressão (e-mail/telefone) é mantida para a pessoa não voltar a ser abordada.
 * Nada aqui roda sozinho: a retenção só lista candidatos para revisão.
 * Exige cliente service_role; workspaceId resolvido no servidor.
 */
import { revoke as revokeMeeting } from "@/modules/meetings/service";
import { anonymizeLandingEvents } from "@/modules/site/landing";
import type { SupabaseClient } from "@supabase/supabase-js";
import { phoneE164 } from "@/lib/format";
import { hasSuppression, suppress, suppressionValues } from "@/modules/contacts/suppression";
import { DECLINED } from "@/modules/sales/proposal-public";
import { chunks, fetchAll } from "@/modules/reports/fetch";
import { removeAttachments } from "./retention";
import { removeContent } from "@/modules/reputation/service";

export const ANONYMOUS = "Titular anonimizado";
export const REMOVED = "[removido]";
/** O que a anonimização não alcança: precisa de revisão manual quando o pedido exigir. */
export const NOT_COVERED = [
  "Reuniões sem vínculo com o contato ou com uma oportunidade dele que citem a pessoa: revise em Reuniões.",
  "Artes, mockups e o conteúdo dos arquivos anexados (anexos só são apagados se você marcar a opção)",
  "Apelidos não informados no pedido e grafias diferentes (erros, sem acento)",
  "Primeiro nome ou apelido em registros sem ligação com o titular",
  "Nome de quem decidiu proposta ou arte quando não confere com o do titular (pode ser outra pessoa)",
  "Registros soltos que citem só o nome, quando há outro contato com o mesmo nome",
  "Tarefas ainda na fila de execução",
  "Escopo da proposta e instruções de entrega da ordem de produção",
  "Cópias em backups e nos provedores externos (WhatsApp, e-mail, anúncios)",
];

type Row = Record<string, unknown>;
type Contact = Row & { id: string; company_id: string | null; name: string; email: string | null; phone: string | null; whatsapp_permission: string };
type Res = { data: unknown; error: { message: string } | null };
function ok<T = Row[]>(r: Res): T {
  if (r.error) throw new Error(r.error.message);
  return r.data as T;
}

async function contactOf(db: SupabaseClient, ws: string, id: string) {
  const c = ok<Contact | null>(await db.from("contacts").select("*").eq("workspace_id", ws).eq("id", id).maybeSingle());
  if (!c) throw new Error("Contato não encontrado.");
  return c;
}

async function hasTable(db: SupabaseClient, table: string) {
  const probe = await db.from(table).select("id").limit(1);
  if (probe.error && !["42P01", "PGRST205"].includes(probe.error.code ?? "")) throw new Error(probe.error.message);
  return !probe.error;
}

/** Tudo que se liga ao titular. Telefone compartilhado com outro contato não arrasta dados dele. */
async function linked(db: SupabaseClient, ws: string, c: Contact) {
  const by = (table: string, column: string, values: string[]) => values.length
    ? Promise.all(chunks(values).map((part) => fetchAll<Row>((a, b) => db.from(table).select("*").eq("workspace_id", ws)
      .in(column, part).order("id").range(a, b)))).then((r) => r.flat())
    : Promise.resolve([] as Row[]);
  const phones = c.phone ? [...new Set([c.phone, ...suppressionValues("phone", c.phone)])] : [];
  const shared = phones.length ? (await by("contacts", "phone", phones)).some((x) => x.id !== c.id) : false;
  const merge = (...lists: Row[][]) => [...new Map(lists.flat().map((r) => [r.id, r])).values()];

  const opportunities = await by("opportunities", "contact_id", [c.id]);
  const oppIds = opportunities.map((o) => o.id as string);
  const conversations = merge(await by("conversations", "contact_id", [c.id]),
    (await by("conversations", "phone", shared ? [] : phones)).filter((x) => !x.contact_id));
  const quoteRequests = merge(await by("quote_requests", "opportunity_id", oppIds),
    await by("quote_requests", "phone", shared ? [] : phones));
  const attachments = merge(await by("attachments", "opportunity_id", oppIds),
    await by("attachments", "quote_request_id", quoteRequests.map((q) => q.id as string)));
  const quotes = await by("quotes", "opportunity_id", oppIds);
  const quoteIds = quotes.map((q) => q.id as string);
  const quoteVersions = await by("quote_versions", "quote_id", quoteIds);

  // Feedback (0040): vinculado, ou sem vínculo mas com o nome completo ou o e-mail do titular como autor.
  let feedback: Row[] = [], feedbackReplies: Row[] = [], feedbackTestimonials: Row[] = [];
  if (await hasTable(db, "feedback_items")) {
    const namesakes = await by("contacts", "name", [c.name]);
    const authors = [c.email, namesakes.some((x) => x.id !== c.id) || c.name === ANONYMOUS ? null : c.name].filter((v): v is string => !!v);
    const byAuthor = (await Promise.all(authors.map((a) => fetchAll<Row>((from, to) => db.from("feedback_items").select("*")
      .eq("workspace_id", ws).ilike("author_label", a.replace(/[\\%_]/g, "\\$&")).order("id").range(from, to))))).flat();
    // Registro vinculado a outro contato não é do titular, mesmo no pedido dele.
    feedback = merge(await by("feedback_items", "contact_id", [c.id]),
      merge(await by("feedback_items", "opportunity_id", oppIds), byAuthor).filter((f) => !f.contact_id));
    feedbackReplies = await by("feedback_replies", "feedback_id", feedback.map((f) => f.id as string));
    if (await hasTable(db, "feedback_testimonials")) {
      feedbackTestimonials = await by("feedback_testimonials", "feedback_id", feedback.map((f) => f.id as string));
    }
  }

  return {
    feedback, feedbackReplies, feedbackTestimonials,
    opportunities, conversations, quoteRequests, attachments, sharedPhone: shared, quotes,
    proposalDecisions: await by("proposal_decisions", "quote_version_id", quoteVersions.map((v) => v.id as string)),
    artDecisions: (await by("art_versions", "quote_id", quoteIds)).filter((a) => a.decided_by_name || a.comment || a.token_hash),
    proposalLinks: await by("proposal_links", "quote_id", quoteIds),
    tasks: await by("tasks", "opportunity_id", oppIds),
    // Plano do diretor (0032): copia nome e histórico da oportunidade.
    directorItems: await hasTable(db, "director_items") ? await by("director_items", "opportunity_id", oppIds) : [],
    evidence: await by("contact_evidence", "contact_id", [c.id]),
    messages: await by("messages", "conversation_id", conversations.map((x) => x.id as string)),
    outreach: await by("outreach_messages", "contact_id", [c.id]),
    enrollments: await by("cadence_enrollments", "contact_id", [c.id]),
    sequences: await by("sequences", "contact_id", [c.id]),
    pastOrders: await by("past_orders", "contact_id", [c.id]),
    activities: await by("activities", "opportunity_id", oppIds),
    qualifications: await by("lead_qualifications", "opportunity_id", oppIds),
    conversions: await by("conversion_events", "opportunity_id", oppIds),
    // Capturas de materiais (0037), sem o hash do link.
    materialDownloads: (await hasTable(db, "material_downloads") ? await by("material_downloads", "contact_id", [c.id]) : [])
      .map((r): Row => ({ ...r, token_hash: undefined })),
    // Reuniões e itens lidos das contas Google (0039).
    ...(await hasTable(db, "meetings")
      // Pelo vínculo direto e pelas oportunidades da pessoa.
      ? { meetings: [...new Map([...await by("meetings", "contact_id", [c.id]), ...await by("meetings", "opportunity_id", oppIds)]
          .map((m) => [m.id, m])).values()], connectorItems: await connectorItemsOf(db, ws, c) }
      : { meetings: [] as Row[], connectorItems: [] as Row[] }),
    // Memória da empresa e recomendações de kit (0036). Sem as tabelas, não há o que tratar.
    ...(await hasTable(db, "company_memory")
      ? { companyMemory: await by("company_memory", "contact_id", [c.id]),
        kitRecommendations: merge(await by("kit_recommendations", "contact_id", [c.id]), await by("kit_recommendations", "opportunity_id", oppIds)) }
      : { companyMemory: [] as Row[], kitRecommendations: [] as Row[] }),
  };
}

const PARTICLES = new Set(["da", "das", "de", "do", "dos", "e"]);
const tokens = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((t) => t && !PARTICLES.has(t));
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Palavra inteira (com acentos): "Ana" não pega "Mariana" nem "semana". */
const matcher = (terms: string[]) => {
  const list = [...new Set(terms.map((t) => t.trim()).filter((t) => t.length > 1 && t !== ANONYMOUS))].sort((a, b) => b.length - a.length);
  return list.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${list.map(escape).join("|")})(?![\\p{L}\\p{N}])`, "giu") : null;
};

/** A decisão é do titular se cada parte do nome digitado está no nome dele ou nos apelidos informados. */
function isSubject(typed: unknown, name: string, aliases: string[]) {
  const own = new Set([name, ...aliases].flatMap(tokens));
  const parts = typeof typed === "string" ? tokens(typed) : [];
  return parts.length > 0 && parts.every((p) => own.has(p));
}

/** Itens do Gmail, Drive e Agenda ligados à pessoa pelo vínculo ou pelo endereço. */
async function connectorItemsOf(db: SupabaseClient, ws: string, c: Contact) {
  const found = new Map<unknown, Row>();
  const add = (rows: Row[]) => rows.forEach((r) => found.set(r.id, r));
  add(ok<Row[]>(await db.from("connector_items").select("*").eq("workspace_id", ws).eq("contact_id", c.id).limit(1000)));
  const email = c.email?.toLowerCase();
  if (email) {
    const like = ok<Row[]>(await db.from("connector_items").select("*").eq("workspace_id", ws)
      .ilike("emails", `%${email.replace(/[\\%_]/g, "\\$&")}%`).limit(1000));
    // "ana@x" também casa "mariana@x": vale só o endereço exato.
    add(like.filter((r) => String(r.emails).split(" ").includes(email)));
  }
  return [...found.values()];
}

/** Rascunhos e eventos preparados para o Google (0062) que levam o endereço do titular. */
async function googleWritesOf(db: SupabaseClient, ws: string, email: string | null | undefined) {
  if (!email || !await hasTable(db, "google_writes")) return [];
  const exact = email.toLowerCase();
  return (await fetchAll<Row>((a, b) => db.from("google_writes").select("id,kind,payload,state,created_at").eq("workspace_id", ws).order("id").range(a, b) as never))
    .filter((r) => JSON.stringify(r.payload).toLowerCase().includes(`"${exact}"`));
}

export async function exportSubject(db: SupabaseClient, ws: string, contactId: string) {
  const contact = await contactOf(db, ws, contactId);
  const data = await linked(db, ws, contact);
  const values = [contact.email && suppressionValues("email", contact.email), contact.phone && suppressionValues("phone", contact.phone)]
    .flatMap((v) => v || []);
  const suppressions = values.length
    ? ok(await db.from("suppressions").select("channel,value,reason,created_at").eq("workspace_id", ws).in("value", values)) : [];
  const company = contact.company_id
    ? ok<Row | null>(await db.from("companies").select("name,city,state").eq("workspace_id", ws).eq("id", contact.company_id).maybeSingle()) : null;
  const { sharedPhone, quotes, proposalLinks, proposalDecisions, artDecisions, ...rest } = data;
  void sharedPhone; void quotes; void proposalLinks;
  // Só as decisões do titular; nome de terceiros e tokens não saem.
  const decided = (rows: Row[]) => rows.filter((r) => isSubject(r.decided_by_name, contact.name, []))
    .map((r) => ({ decided_by_name: r.decided_by_name, comment: r.comment, decided_at: r.decided_at }));
  return {
    generatedAt: new Date().toISOString(), contact, company, ...rest,
    googleWrites: await googleWritesOf(db, ws, contact.email),
    proposalDecisions: decided(proposalDecisions), artDecisions: decided(artDecisions), suppressions, notCovered: NOT_COVERED,
  };
}

export type Correction = { name: string; job_title: string | null; email: string | null; phone: string | null };

/** Corrige o cadastro. Se o valor antigo estava suprimido, o novo também fica: corrigir não contorna opt-out. */
export async function correctSubject(db: SupabaseClient, ws: string, contactId: string, next: Correction) {
  const c = await contactOf(db, ws, contactId);
  const phone = next.phone ? phoneE164(next.phone) : null;
  if (next.phone && !phone) throw new Error("Telefone inválido.");
  const email = next.email?.trim().toLowerCase() || null;
  for (const channel of ["email", "whatsapp", "phone"] as const) {
    const before = channel === "email" ? c.email : c.phone, after = channel === "email" ? email : phone;
    if (!before || !after || suppressionValues(channel, before)[0] === suppressionValues(channel, after)[0]) continue;
    if (await hasSuppression(db, ws, channel, before)) await suppress(db, ws, channel, after, "Mantida na correção de dados do titular");
  }
  // Antes do cadastro: se falhar aqui, o nome antigo ainda está lá para repetir.
  if (c.name.trim() !== next.name.trim()) await renameLinked(db, ws, c, next.name.trim());
  ok(await db.from("contacts").update({ name: next.name, job_title: next.job_title, email, phone })
    .eq("workspace_id", ws).eq("id", contactId));
  return (["name", "job_title", "email", "phone"] as const).filter((k) => (c[k] ?? null) !== ({ ...next, email, phone })[k]);
}

/** Troca o nome antigo só onde ele é o valor gravado (ou está no título) em registros do próprio titular. */
async function renameLinked(db: SupabaseClient, ws: string, c: Contact, name: string) {
  const d = await linked(db, ws, c);
  const old = c.name.trim().toLowerCase();
  const same = (v: unknown) => typeof v === "string" && v.trim().toLowerCase() === old;
  const set = async (table: string, rows: Row[], column: string) => {
    for (const r of rows) if (same(r[column])) ok(await db.from(table).update({ [column]: name }).eq("workspace_id", ws).eq("id", r.id));
  };
  await set("proposal_decisions", d.proposalDecisions, "decided_by_name");
  await set("art_versions", d.artDecisions, "decided_by_name");
  await set("quote_requests", d.quoteRequests, "name");
  const re = matcher([c.name]);
  for (const o of d.opportunities) {
    const title = re ? String(o.title).replace(re, () => name) : o.title;
    if (title !== o.title) ok(await db.from("opportunities").update({ title }).eq("workspace_id", ws).eq("id", o.id));
  }
}

const PREVIEW_LABEL: Record<string, string> = {
  contacts: "Cadastro do titular (nome, cargo, e-mail e telefone)", messages: "Mensagens (texto e mídia apagados)",
  conversations: "Conversas (telefone trocado e conversa encerrada)", outreach_messages: "Abordagens enviadas ou preparadas",
  cadence_enrollments: "Cadências interrompidas", sequences: "Sequências interrompidas", quote_requests: "Pedidos de cotação",
  opportunities: "Oportunidades (textos revisados)", activities: "Atividades (texto apagado)", lead_qualifications: "Qualificações",
  conversion_events: "Conversões", tasks: "Tarefas (título revisado)", director_items: "Itens do plano do diretor",
  director_briefings: "Briefings do diretor", director_reports: "Relatórios do diretor", proposal_decisions: "Decisões de proposta",
  art_versions: "Artes (decisão e link)", proposal_links: "Links de proposta revogados", material_downloads: "Capturas de materiais",
  meetings: "Reuniões (texto e áudio revogados)", connector_items: "E-mails, arquivos e eventos do Google (conteúdo apagado)",
  google_writes: "Rascunhos e eventos preparados para o Google (excluídos)", company_memory: "Memória da empresa (excluída)",
  kit_recommendations: "Recomendações de kit", feedback_items: "Avaliações e comentários", feedback_replies: "Respostas a avaliações",
  feedback_testimonials: "Depoimentos (saem do ar)", contact_evidence: "Comprovantes de origem (excluídos)",
  reactivation_drafts: "Rascunhos de reativação da empresa (excluídos)", agent_tasks: "Tarefas dos agentes", agent_runs: "Execuções dos agentes",
  tool_calls: "Registro de ferramentas", skill_runs: "Execuções de Skills", agent_memory: "Memória dos agentes",
  webhook_events: "Eventos recebidos de provedores", assistant_messages: "Conversas com o assistente", jobs: "Fila (itens encerrados)",
  approvals: "Aprovações (conteúdo apagado)", audit_log: "Detalhes da auditoria", process_versions: "Regras de processos",
  simulator_scenarios: "Cenários salvos",
};

/** O que a anonimização vai alterar, por tipo de registro. Só lê. Apelidos e anexos são escolhidos depois. */
export async function previewAnonymization(db: SupabaseClient, ws: string, contactId: string) {
  const c = await contactOf(db, ws, contactId);
  const d = await linked(db, ws, c);
  const found = new Map<string, Set<unknown>>();
  const add = (table: string, ids: unknown[]) => {
    const set = found.get(table) ?? new Set();
    for (const id of ids) set.add(id);
    found.set(table, set);
  };
  const name = c.name === ANONYMOUS ? "" : c.name.trim();
  const rows: [string, Row[]][] = [
    ["contacts", [c]], ["messages", d.messages], ["conversations", d.conversations], ["outreach_messages", d.outreach],
    ["cadence_enrollments", d.enrollments.filter((e) => e.status !== "done")], ["sequences", d.sequences.filter((e) => e.status !== "done")],
    ["quote_requests", d.quoteRequests], ["opportunities", d.opportunities], ["activities", d.activities.filter((a) => a.kind !== "stage")],
    ["lead_qualifications", d.qualifications], ["conversion_events", d.conversions], ["tasks", d.tasks], ["director_items", d.directorItems],
    ["proposal_decisions", d.proposalDecisions.filter((r) => isSubject(r.decided_by_name, name, []))],
    ["art_versions", d.artDecisions.filter((r) => r.token_hash || isSubject(r.decided_by_name, name, []))],
    ["proposal_links", d.proposalLinks.filter((l) => !l.revoked_at)], ["material_downloads", d.materialDownloads],
    ["meetings", d.meetings], ["connector_items", d.connectorItems], ["google_writes", await googleWritesOf(db, ws, c.email)],
    ["company_memory", d.companyMemory], ["kit_recommendations", d.kitRecommendations], ["feedback_items", d.feedback],
    ["contact_evidence", d.evidence],
    ["reactivation_drafts", c.company_id
      ? ok(await db.from("reactivation_drafts").select("id").eq("workspace_id", ws).eq("company_id", c.company_id)) : []],
  ];
  for (const [table, list] of rows) add(table, list.map((r) => r.id));
  await scrubMentions(db, ws, c, d.sharedPhone, add);
  return {
    contact: [c.name, c.job_title as string | null, c.email, c.phone].filter((v): v is string => !!v),
    rows: [...found].filter(([, ids]) => ids.size).map(([table, ids]) => ({ label: PREVIEW_LABEL[table] ?? table, count: ids.size })),
    attachments: d.attachments.length,
  };
}

/**
 * Anonimiza mantendo linhas, datas, etapas e valores (os indicadores não mudam). O contato é o último
 * passo: se algo falhar no meio, ele ainda tem e-mail/telefone para repetir a operação.
 */
export async function anonymizeSubject(
  db: SupabaseClient, ws: string, contactId: string, options: { removeFiles?: boolean; aliases?: string[] } = {},
) {
  const c = await contactOf(db, ws, contactId);
  const d = await linked(db, ws, c);
  const reason = "Titular anonimizado a pedido (LGPD)";
  if (c.email && suppressionValues("email", c.email).length) await suppress(db, ws, "any", c.email, reason);
  if (c.phone) for (const value of suppressionValues("any", c.phone)) await suppress(db, ws, "any", value, reason);

  const patch = async (table: string, ids: unknown[], values: Row) => {
    for (const part of chunks(ids as string[])) ok(await db.from(table).update(values).eq("workspace_id", ws).in("id", part));
  };
  const ids = (rows: Row[]) => rows.map((r) => r.id);

  await patch("messages", ids(d.messages), { body: null, media: null });
  await patch("messages", ids(d.messages.filter((m) => m.status === "queued")), { status: "blocked", status_detail: reason });
  for (const conv of d.conversations) {
    // phone é obrigatório e único por operação.
    await patch("conversations", [conv.id], { phone: `anon-${String(conv.id)}`, referral: null, status: "closed" });
  }
  await patch("outreach_messages", ids(d.outreach), { body: REMOVED, subject: null, context: {}, result: null, block_reason: null });
  const stop = { status: "stopped", stop_reason: reason, next_at: null };
  await patch("cadence_enrollments", ids(d.enrollments.filter((e) => e.status !== "done")), stop);
  await patch("sequences", ids(d.sequences.filter((e) => e.status !== "done")), stop);
  for (const q of d.quoteRequests) {
    await patch("quote_requests", [q.id], {
      name: ANONYMOUS, phone: "anonimizado", description: null, origin: { channel: (q.origin as { channel?: string } | null)?.channel ?? "unknown" },
      // CPF é dado pessoal; CNPJ é da empresa.
      ...(String(q.document ?? "").replace(/\D/g, "").length === 14 ? {} : { document: null }),
    });
  }
  await anonymizeLandingEvents(db, ws, d.quoteRequests.map((q) => q.id as string));
  // Repetição (ex.: apelido lembrado depois): o cadastro já não tem nome, só os apelidos valem.
  const name = c.name === ANONYMOUS ? "" : c.name.trim();
  const aliases = (options.aliases ?? []).map((a) => a.trim()).filter((a) => a.length > 1);
  // Primeiro nome e apelidos só valem aqui, no que é comprovadamente do titular.
  const first = name.split(/\s+/)[0];
  const local = matcher([name, first.length > 2 ? first : "", ...aliases]);
  const scrub = (v: unknown) => (typeof v === "string" && local ? v.replace(local, ANONYMOUS) : v);
  for (const o of d.opportunities) {
    await patch("opportunities", [o.id], {
      title: scrub(o.title), signal_reason: scrub(o.signal_reason), next_action: scrub(o.next_action), viability_note: scrub(o.viability_note), ...(o.delivery_destination ? { delivery_destination: null } : {}),
    });
  }
  // O texto das atividades de etapa é o nome da etapa e conta nos indicadores.
  await patch("activities", ids(d.activities.filter((a) => a.kind !== "stage")), { body: null });
  await patch("lead_qualifications", ids(d.qualifications), { data: {}, summary: null, suggested_reply: null, handoff_reason: null });
  await patch("conversion_events", ids(d.conversions), { payload: {} });
  await patch("conversion_events", ids(d.conversions.filter((e) => e.status === "pending")), { status: "skipped", detail: reason });
  for (const t of d.tasks) await patch("tasks", [t.id], { title: scrub(t.title) });
  // Itens do diretor e a Skill que a aprovação disparou (leva o histórico como entrada).
  for (const i of d.directorItems) {
    await patch("director_items", [i.id], {
      title: scrub(i.title), next_action: scrub(i.next_action), dependency: scrub(i.dependency), note: scrub(i.note),
      reasons: JSON.stringify((i.reasons as { factor: string; reason: unknown }[]).map((r) => ({ ...r, reason: scrub(r.reason) }))),
    });
  }
  const skillTasks = d.directorItems.flatMap((i) => (i.skill_task_id ? [i.skill_task_id as string] : []));
  await patch("agent_tasks", skillTasks, { input: {}, output: null, summary: null, error: null });
  if (skillTasks.length && await hasTable(db, "skill_runs")) {
    for (const part of chunks(skillTasks)) {
      ok(await db.from("skill_runs").update({ input: {}, output: null, error: null }).eq("workspace_id", ws).in("task_id", part));
    }
  }
  // O marcador de recusa fica: ele decide o estado da proposta.
  const mine = (rows: Row[]) => rows.filter((r) => isSubject(r.decided_by_name, name, aliases));
  const free = (r: Row) => (String(r.comment ?? "").startsWith(DECLINED) ? DECLINED : null);
  const decisions = mine(d.proposalDecisions), arts = mine(d.artDecisions);
  for (const r of decisions) await patch("proposal_decisions", [r.id], { decided_by_name: ANONYMOUS, comment: free(r) });
  for (const r of arts) await patch("art_versions", [r.id], { decided_by_name: ANONYMOUS, comment: null });
  // Comentários de quem não é o titular: troca só as citações a ele.
  for (const [table, rows] of [["proposal_decisions", d.proposalDecisions], ["art_versions", d.artDecisions]] as const) {
    for (const r of rows) {
      if (decisions.includes(r) || arts.includes(r) || scrub(r.comment) === r.comment) continue;
      await patch(table, [r.id], { comment: scrub(r.comment) });
    }
  }
  // Auditoria das decisões dele (guarda o nome digitado).
  await clearDecisionAudit(db, ws, "quote_versions", decisions.map((r) => String(r.quote_version_id)));
  await clearDecisionAudit(db, ws, "art_versions", ids(arts) as string[]);
  // Capturas: o link morre e a origem fica só com o canal.
  for (const m of d.materialDownloads) {
    await patch("material_downloads", [m.id], {
      token_hash: null, token_expires_at: null, marketing_opt_in: false,
      origin: { channel: (m.origin as { channel?: string } | null)?.channel ?? "unknown" },
    });
  }
  // Reuniões: mesma revogação da tela (texto, áudio e memória). Dos itens do Google fica só o identificador.
  for (const m of d.meetings) {
    await revokeMeeting(db, ws, String(m.id));
    await patch("meetings", [m.id], { title: REMOVED, purpose: REMOVED });
  }
  // Tarefas e lembretes criados a partir desses itens levam o título deles.
  await patch("tasks", ids(d.connectorItems), { title: REMOVED });
  for (const part of chunks(ids(d.connectorItems) as string[])) {
    ok(await db.from("tasks").update({ title: REMOVED }).eq("workspace_id", ws).in("dedupe_key", part.map((id) => `calendar:${id}`)));
  }
  for (const part of chunks((await googleWritesOf(db, ws, c.email)).map((r) => r.id as string))) {
    ok(await db.from("google_writes").delete().eq("workspace_id", ws).in("id", part));
  }
  await patch("connector_items", ids(d.connectorItems), {
    erased_at: new Date().toISOString(), title: REMOVED, data: {}, emails: "", company_id: null, contact_id: null, opportunity_id: null,
  });
  // Links em aberto não valem mais.
  const now = new Date().toISOString();
  await patch("proposal_links", ids(d.proposalLinks.filter((l) => !l.revoked_at)), { revoked_at: now });
  await patch("art_versions", ids(d.artDecisions.filter((a) => a.token_hash)), { token_hash: null, token_expires_at: null });
  // O que foi aprendido sobre a pessoa é apagado; o pedido livre das recomendações também.
  if (d.companyMemory.length) {
    for (const part of chunks(ids(d.companyMemory) as string[])) ok(await db.from("company_memory").delete().eq("workspace_id", ws).in("id", part));
  }
  await patch("kit_recommendations", ids(d.kitRecommendations), { brief: {} });
  await removeContent(db, ws, ids(d.feedback) as string[]);
  // Antes de apagar o contato: se falhar aqui, ele ainda identifica o que falta.
  await scrubMentions(db, ws, c, d.sharedPhone);
  if (c.company_id) ok(await db.from("reactivation_drafts").delete().eq("workspace_id", ws).eq("company_id", c.company_id));
  if (options.removeFiles) await removeAttachments(db, ws, ids(d.attachments) as string[]);
  if (d.evidence.length) ok(await db.from("contact_evidence").delete().eq("workspace_id", ws).eq("contact_id", contactId));
  ok(await db.from("contacts").update({
    name: ANONYMOUS, job_title: null, email: null, phone: null, source: "anonimizado", permission_source: null, permission_at: null,
    whatsapp_permission: "opted_out",
  }).eq("workspace_id", ws).eq("id", contactId));
  return {
    conversations: d.conversations.length, messages: d.messages.length, opportunities: d.opportunities.length,
    quoteRequests: d.quoteRequests.length, decisions: decisions.length + arts.length, attachmentsRemoved: options.removeFiles ? d.attachments.length : 0,
  };
}

/** Só o registro da decisão (guarda o nome digitado); o resto do histórico fica. */
export async function clearDecisionAudit(db: SupabaseClient, ws: string, entity: string, entityIds: string[]) {
  for (const part of chunks(entityIds)) {
    ok(await db.from("audit_log").update({ detail: {} }).eq("workspace_id", ws).eq("entity", entity)
      .in("action", ["approved", "changes_requested"]).in("entity_id", part));
  }
}

/**
 * Registros sem vínculo direto (webhooks, agentes, memória, relatórios, fila, aprovações, assistente,
 * auditoria): procura pelo nome completo, e-mail ou telefone. Telefone compartilhado não é usado; nome
 * igual ao de outro contato também não.
 */
async function scrubMentions(db: SupabaseClient, ws: string, c: Contact, sharedPhone: boolean,
  /** Prévia: só anota o que seria alterado, sem gravar. */
  tally?: (table: string, ids: unknown[]) => void) {
  const phone = !sharedPhone && c.phone ? suppressionValues("phone", c.phone).map((v) => v.replace(/\D/g, "")) : [];
  const name = c.name.trim();
  const namesakes = ok(await db.from("contacts").select("id").eq("workspace_id", ws)
    .ilike("name", name.replace(/[\\%_]/g, "\\$&")).neq("id", c.id));
  const terms = [namesakes.length ? "" : name, c.email ?? "", ...phone]
    .filter((t) => t.length > 5 && t !== ANONYMOUS).map((t) => t.toLowerCase());
  if (!terms.length) return;
  const mentions = (v: unknown) => {
    const text = JSON.stringify(v ?? "").toLowerCase();
    return terms.some((t) => text.includes(t));
  };
  const find = async (table: string, columns: string[], keep: (r: Row) => boolean = () => false) =>
    (await fetchAll<Row>((a, b) => db.from(table).select(["id", ...columns].join(",")).eq("workspace_id", ws).order("id").range(a, b) as never))
      .filter((r) => !keep(r) && mentions(columns.map((k) => r[k])));
  const write = async (table: string, rows: Row[], values: Row) => {
    if (tally) return tally(table, rows.map((r) => r.id));
    for (const part of chunks(rows.map((r) => r.id as string))) ok(await db.from(table).update(values).eq("workspace_id", ws).in("id", part));
  };
  const scrub = async (table: string, columns: string[], values: Row, keep?: (r: Row) => boolean) =>
    write(table, await find(table, columns, keep), values);
  /** Troca só os textos que citam a pessoa e mantém o resto da estrutura. */
  const re = matcher([name, ...terms]);
  const deep = (v: unknown): unknown => (typeof v === "string" ? (re ? v.replace(re, ANONYMOUS) : v)
    : Array.isArray(v) ? v.map(deep)
    : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x)])) : v);
  const rewrite = async (table: string, column: string) => {
    for (const r of await find(table, [column])) await write(table, [r], { [column]: deep(r[column]) });
  };

  await scrub("webhook_events", ["payload"], { payload: {} });
  await scrub("assistant_messages", ["body", "sources"], { body: REMOVED, sources: [] });
  await scrub("agent_tasks", ["input", "output", "summary", "error"], { input: {}, output: null, summary: null, error: null });
  await rewrite("agent_tasks", "title");
  await rewrite("agent_tasks", "review_note");
  await scrub("agent_runs", ["summary", "evidence", "actions", "error"], { summary: null, evidence: [], actions: [], error: null });
  await scrub("tool_calls", ["detail"], { detail: null });
  // Execuções de Skills (0029): o banco só permite apagar entrada, saída e erro. Sem a tabela, não há o que apagar.
  const skills = await db.from("skill_runs").select("id").limit(1);
  if (!skills.error) await scrub("skill_runs", ["input", "output", "error"], { input: {}, output: null, error: null });
  else if (!["42P01", "PGRST205"].includes(skills.error.code ?? "")) throw new Error(skills.error.message);
  // Corpo de e-mail e texto de documento (0039) podem citar quem não está nos endereços. O item é apagado
  // inteiro e marcado, para a próxima sincronização não trazer de volta.
  if (await hasTable(db, "connector_items")) {
    // Linhas quebradas no meio do nome contam como espaço.
    const flat = (v: unknown) => JSON.stringify(v ?? "").replace(/(?:\\[nrt]|\s)+/g, " ").toLowerCase();
    const cited = (await fetchAll<Row>((a, b) => db.from("connector_items").select("id,title,data").eq("workspace_id", ws).order("id").range(a, b) as never))
      .filter((r) => terms.some((t) => flat([r.title, r.data]).includes(t)));
    const citedIds = cited.map((r) => r.id as string);
    await write("connector_items", cited, { erased_at: new Date().toISOString(), title: REMOVED, data: {}, emails: "" });
    for (const part of tally ? [] : chunks(citedIds)) {
      ok(await db.from("tasks").update({ title: REMOVED }).eq("workspace_id", ws).in("id", part));
      ok(await db.from("tasks").update({ title: REMOVED }).eq("workspace_id", ws).in("dedupe_key", part.map((id) => `calendar:${id}`)));
    }
  }
  if (await hasTable(db, "google_writes")) {
    const rows = await fetchAll<Row>((a, b) => db.from("google_writes").select("id,payload").eq("workspace_id", ws).order("id").range(a, b) as never);
    const cited = rows.filter((r) => terms.some((t) => JSON.stringify(r.payload).toLowerCase().includes(t))).map((r) => r.id as string);
    tally?.("google_writes", cited);
    for (const part of tally ? [] : chunks(cited)) ok(await db.from("google_writes").delete().eq("workspace_id", ws).in("id", part));
  }
  await rewrite("agent_memory", "value");
  await rewrite("director_reports", "content");
  // Cenários salvos (0045): o nome é digitado por pessoa.
  if (await hasTable(db, "simulator_scenarios")) await rewrite("simulator_scenarios", "name");
  // Briefing e plano do diretor (0032). Sem as tabelas, não há o que apagar.
  const director = await db.from("director_items").select("id").limit(1);
  if (!director.error) {
    await rewrite("director_briefings", "content");
    for (const column of ["title", "note", "next_action"]) await rewrite("director_items", column);
  } else if (!["42P01", "PGRST205"].includes(director.error.code ?? "")) throw new Error(director.error.message);
  // Regras de processos (0034): texto escrito por pessoas pode citar o titular. O hash fica marcado.
  const processes = await db.from("process_versions").select("id").limit(1);
  if (!processes.error) {
    for (const r of await find("process_versions", ["content", "content_hash"], (v) => !mentions(v.content))) {
      await write("process_versions", [r], { content: deep(r.content), content_hash: `anonimizado:${r.content_hash}` });
    }
  } else if (!["42P01", "PGRST205"].includes(processes.error.code ?? "")) throw new Error(processes.error.message);
  // Memória e recomendações (0036): texto escrito por pessoas pode citar o titular.
  if (await hasTable(db, "company_memory")) {
    for (const column of ["key", "value", "source_url"]) await rewrite("company_memory", column);
    await rewrite("kit_recommendations", "brief");
  }
  // Feedback (0040): registros de outras pessoas podem citar o titular.
  if (await hasTable(db, "feedback_items")) {
    for (const column of ["author_label", "body", "resolution_note", "lesson", "testimonial_consent_note"]) await rewrite("feedback_items", column);
    await rewrite("feedback_replies", "body");
    if (await hasTable(db, "feedback_testimonials")) {
      // Depoimento que cita o titular sai do ar.
      const cited = await find("feedback_testimonials", ["quote", "display_name", "consent_note"]);
      await write("feedback_testimonials", cited, { quote: REMOVED, display_name: "", consent_note: REMOVED, revoked_at: new Date().toISOString() });
    }
  }
  // Fila: só o que já terminou.
  const jobs = await find("jobs", ["status", "payload", "last_error"], (r) => !["done", "failed", "cancelled"].includes(String(r.status)));
  await write("jobs", jobs, { payload: {}, last_error: null });
  // Sem conteúdo não dá para reprocessar.
  await write("jobs", jobs.filter((j) => j.status === "failed"), { status: "cancelled" });
  // Sem o conteúdo o hash não confere: a aprovação deixa de valer.
  const approvals = await find("approvals", ["status", "title", "content"]);
  await write("approvals", approvals, { title: REMOVED, content: {} });
  await write("approvals", approvals.filter((a) => a.status === "pending" || a.status === "approved"), { expires_at: new Date().toISOString() });
  await scrub("audit_log", ["detail", "action"], { detail: {} }, (r) => String(r.action).startsWith("privacy_"));
}

/** radar_settings.channels.privacy.retention_months; ausente ou inválido = desligado. */
export function retentionMonths(channels: unknown): number | null {
  const n = (channels as { privacy?: { retention_months?: unknown } } | null)?.privacy?.retention_months;
  return typeof n === "number" && Number.isInteger(n) && n >= 6 && n <= 120 ? n : null;
}

export const RETENTION_PAGE = 100;
/**
 * Contatos antigos sem conversa, contato ou oportunidade desde o corte. Só lista: a pessoa decide
 * um a um. A página vem do banco; os com movimento recente saem dela.
 */
export async function retentionCandidates(db: SupabaseClient, ws: string, months: number, page = 1, now = new Date()) {
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - months);
  const since = cutoff.toISOString();
  const from = (page - 1) * RETENTION_PAGE;
  const rows = ok<{ id: string; name: string; created_at: string }[]>(await db.from("contacts").select("id,name,created_at")
    .eq("workspace_id", ws).neq("name", ANONYMOUS).lt("created_at", since)
    .order("created_at").order("id").range(from, from + RETENTION_PAGE));
  const list = rows.slice(0, RETENTION_PAGE), ids = list.map((r) => r.id);
  const active = new Set<unknown>();
  if (ids.length) {
    const recent = async (table: string, column: string) => {
      const found = ok(await db.from(table).select("contact_id").eq("workspace_id", ws).in("contact_id", ids).gte(column, since));
      for (const r of found) active.add(r.contact_id);
    };
    await recent("conversations", "last_inbound_at");
    await recent("opportunities", "created_at");
    await recent("outreach_messages", "created_at");
    await recent("past_orders", "ordered_on");
  }
  return { candidates: list.filter((r) => !active.has(r.id)), hasNext: rows.length > RETENTION_PAGE };
}
