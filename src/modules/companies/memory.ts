/**
 * Memória comercial da empresa: fatos com fonte sobre a entidade `companies` já existente. A linha do tempo
 * e o resumo são lidos dos registros na hora (nada em cache ou índice para ficar desatualizado).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { brl, date, today } from "@/lib/format";
import { chunks } from "@/modules/reports/fetch";
import { suppressionValues } from "@/modules/contacts/suppression";
import { createOpportunity, isProtected } from "@/modules/crm/service";
import { isOrder } from "@/modules/reports/metrics";
import { loadOpportunities, loadSales, missingTable } from "@/modules/reports/sales";
import { matchImported } from "@/modules/retention/rules";
import { taskKey } from "@/modules/retention/followup";

export const KINDS = { fact: "Fato verificado", preference: "Preferência declarada", inference: "Inferência", objection: "Objeção" } as const;
export const SOURCES = { manual: "Registro da equipe", conversation: "Conversa", order: "Pedido", quote: "Orçamento ou proposta",
  event: "Evento", signal: "Sinal", document: "Documento" } as const;
export const CONFIDENCE = { low: "baixa", medium: "média", high: "alta" } as const;
export const STATUS = { current: "Vigente", outdated: "Desatualizado", contested: "Contestado" } as const;
export type Kind = keyof typeof KINDS;

/** O que cada agente pode receber, por finalidade. Informação restrita nunca vai para agente. */
export const PURPOSES = {
  prospecting: ["fact", "preference"], attendance: ["fact", "preference", "objection"], proposal: ["fact", "preference", "objection"],
  retention: ["fact", "preference"], director: ["fact", "objection", "inference"], marketing: ["preference"],
} as const satisfies Record<string, readonly Kind[]>;
export type Purpose = keyof typeof PURPOSES;

export type Fact = {
  id: string; company_id: string; contact_id: string | null; kind: Kind; key: string; value: string; source_type: keyof typeof SOURCES;
  source_id: string | null; source_url: string | null; event_date: string | null; confidence: keyof typeof CONFIDENCE;
  sensitivity: "normal" | "restricted"; author_id: string | null; skill: string | null; status: keyof typeof STATUS;
  superseded_by: string | null; expires_on: string | null; updated_at: string;
};
const COLUMNS = "id,company_id,contact_id,kind,key,value,source_type,source_id,source_url,event_date,confidence,sensitivity,author_id,skill,status,superseded_by,expires_on,updated_at";

export type FactInput = {
  companyId: string; contactId?: string | null; kind: Kind; key: string; value: string; sourceType: keyof typeof SOURCES;
  sourceId?: string | null; sourceUrl?: string | null; eventDate?: string | null; confidence?: keyof typeof CONFIDENCE;
  sensitivity?: "normal" | "restricted"; expiresOn?: string | null; skill?: string | null;
  /** Só para gravação pelo servidor; com sessão de usuário o banco impõe quem está logado. */
  authorId?: string | null;
};

/** Filtro por palavras: não é garantia, a regra de uso continua sendo do operador. */
const SENSITIVE: [RegExp, string][] = [
  [/\b(senha|password|token|api[ _-]?key|credencial|cvv|cart[aã]o de cr[eé]dito)\b/i, "credencial ou dado de pagamento"],
  [/\d{3}\.?\d{3}\.?\d{3}-\d{2}/, "CPF"],
  [/\b(diab[eé]tic|doen[cç]a|diagn[oó]stic|gr[aá]vid|defici[eê]ncia|religi|evang[eé]lic|cat[oó]lic|partido|eleitor|orienta[cç][aã]o sexual|homossexual|ra[cç]a|etnia|sindica)/i,
    "dado pessoal sensível"],
];
export const sensitiveReason = (text: string) => SENSITIVE.find(([re]) => re.test(text))?.[1] ?? null;

const NO_TABLE = "Aplique a migração 0036 para usar a memória da empresa.";
type Res<T> = { data: T; error: { message: string; code?: string } | null };
function ok<T>(r: Res<unknown>): T {
  if (r.error) throw new Error(r.error.message);
  return r.data as T;
}

/** Vale para a operação inteira ou só para esta empresa. `null` = tabela ainda não existe. */
export async function memoryDisabled(db: SupabaseClient, ws: string, companyId: string) {
  const r = await db.from("company_memory_settings").select("company_id,disabled").eq("workspace_id", ws).eq("disabled", true).limit(1000);
  if (r.error) {
    if (missingTable(r.error)) return null;
    throw new Error(r.error.message);
  }
  const rows = r.data as { company_id: string | null }[];
  return { company: rows.some((x) => x.company_id === companyId), workspace: rows.some((x) => x.company_id === null) };
}

export async function setMemoryDisabled(db: SupabaseClient, ws: string, companyId: string | null, disabled: boolean) {
  const q = db.from("company_memory_settings").select("id").eq("workspace_id", ws);
  const found = ok<{ id: string }[]>(await (companyId ? q.eq("company_id", companyId) : q.is("company_id", null)));
  ok(found.length
    ? await db.from("company_memory_settings").update({ disabled, updated_at: new Date().toISOString() }).eq("workspace_id", ws).eq("id", found[0].id)
    : await db.from("company_memory_settings").insert({ workspace_id: ws, company_id: companyId, disabled }));
}

const listFacts = async (db: SupabaseClient, ws: string, companyId: string) => {
  const r = await db.from("company_memory").select(COLUMNS).eq("workspace_id", ws).eq("company_id", companyId)
    .order("updated_at", { ascending: false }).limit(300);
  if (r.error && missingTable(r.error)) return null;
  return ok<Fact[]>(r);
};

/** Mesmo assunto com valor diferente fica contestado (os dois) até alguém corrigir. */
export async function addFact(db: SupabaseClient, ws: string, f: FactInput): Promise<{ id: string } | { error: string }> {
  const off = await memoryDisabled(db, ws, f.companyId);
  if (!off) return { error: NO_TABLE };
  if (off.company || off.workspace) return { error: "A memória está desligada para esta empresa." };
  const key = f.key.trim().toLowerCase().slice(0, 80), value = f.value.trim().slice(0, 500);
  if (!key || !value) return { error: "Informe o assunto e o que foi registrado." };
  const reason = sensitiveReason(`${key} ${value}`);
  if (reason) return { error: `Não registramos ${reason} na memória.` };
  if (f.sourceUrl && !/^(https?:\/\/|\/(?!\/))/i.test(f.sourceUrl)) return { error: "Link da fonte inválido." };
  const matching = (await listFacts(db, ws, f.companyId) ?? []).filter((x) => x.key === key && x.kind === f.kind && x.status !== "outdated");
  // Informação vencida não disputa com a nova: vira histórico.
  const now = today();
  const expired = matching.filter((x) => x.expires_on && x.expires_on < now);
  if (expired.length) {
    ok(await db.from("company_memory").update({ status: "outdated" }).eq("workspace_id", ws).in("id", expired.map((x) => x.id)));
  }
  const same = matching.filter((x) => !expired.includes(x));
  const equal = same.find((x) => x.value.toLowerCase() === value.toLowerCase());
  if (equal) return { id: equal.id };
  const inserted = ok<{ id: string }>(await db.from("company_memory").insert({
    workspace_id: ws, company_id: f.companyId, contact_id: f.contactId ?? null, kind: f.kind, key, value,
    source_type: f.sourceType, source_id: f.sourceId ?? null, source_url: f.sourceUrl ?? null, event_date: f.eventDate ?? null,
    confidence: f.confidence ?? "medium", sensitivity: f.sensitivity ?? "normal", expires_on: f.expiresOn ?? null,
    skill: f.skill ?? null, ...(f.authorId ? { author_id: f.authorId } : {}), status: same.length ? "contested" : "current",
  }).select("id").single());
  if (same.length) {
    ok(await db.from("company_memory").update({ status: "contested" }).eq("workspace_id", ws).in("id", same.map((x) => x.id)));
  }
  return { id: inserted.id };
}

/** Correção humana: o valor novo passa a ser o vigente e os anteriores do mesmo assunto ficam no histórico. */
export async function correctFact(db: SupabaseClient, ws: string, id: string, value: string, today: string):
  Promise<{ id: string } | { error: string }> {
  const old = ok<Fact | null>(await db.from("company_memory").select(COLUMNS).eq("workspace_id", ws).eq("id", id).maybeSingle());
  if (!old) return { error: "Registro não encontrado." };
  const next = value.trim().slice(0, 500);
  if (!next) return { error: "Informe o valor correto." };
  const reason = sensitiveReason(next);
  if (reason) return { error: `Não registramos ${reason} na memória.` };
  const off = await memoryDisabled(db, ws, old.company_id);
  if (!off || off.company || off.workspace) return { error: "A memória está desligada para esta empresa." };
  const inserted = ok<{ id: string }>(await db.from("company_memory").insert({
    workspace_id: ws, company_id: old.company_id, contact_id: old.contact_id, kind: old.kind, key: old.key, value: next,
    source_type: "manual", event_date: today, confidence: "high", sensitivity: old.sensitivity, status: "current",
  }).select("id").single());
  ok(await db.from("company_memory").update({ status: "outdated", superseded_by: inserted.id, updated_at: new Date().toISOString() })
    .eq("workspace_id", ws).eq("company_id", old.company_id).eq("key", old.key).eq("kind", old.kind)
    .in("status", ["current", "contested"]).neq("id", inserted.id));
  return { id: inserted.id };
}

export async function deleteFact(db: SupabaseClient, ws: string, id: string) {
  ok(await db.from("company_memory").delete().eq("workspace_id", ws).eq("id", id));
}

const usable = (f: Fact, today: string) => f.status === "current" && !(f.expires_on && f.expires_on < today);
const sourceOf = (f: Fact) => [SOURCES[f.source_type], f.event_date && date(f.event_date), f.source_url].filter(Boolean).join(" · ");

/**
 * Contexto para um agente: poucos fatos vigentes, da finalidade, com a fonte. O texto é dado, nunca instrução.
 * `terms` filtra por assunto. Nunca usar com visitante não identificado.
 */
export async function recall(db: SupabaseClient, ws: string, companyId: string, purpose: Purpose, today: string,
  o: { terms?: string[]; limit?: number } = {}) {
  const off = await memoryDisabled(db, ws, companyId);
  if (!off || off.company || off.workspace) return [];
  const kinds: readonly Kind[] = PURPOSES[purpose];
  const terms = (o.terms ?? []).map((t) => t.toLowerCase());
  return (await listFacts(db, ws, companyId) ?? [])
    .filter((f) => usable(f, today) && f.sensitivity === "normal" && kinds.includes(f.kind)
      && (!terms.length || terms.some((t) => `${f.key} ${f.value}`.toLowerCase().includes(t))))
    .slice(0, o.limit ?? 8)
    .map((f) => ({ id: f.id, kind: KINDS[f.kind], key: f.key, value: f.value, confidence: CONFIDENCE[f.confidence], source: sourceOf(f),
      // Data do evento; sem ela, a da última atualização (`dateOf` diz qual das duas).
      date: new Date(f.event_date ?? f.updated_at).toISOString().slice(0, 10), dateOf: f.event_date ? "evento" as const : "atualização" as const }));
}

export type TimelineItem = { at: string; label: string; href: string | null };

/** Perfil 360: tudo lido dos registros existentes, sem cadastro paralelo. `null` = empresa inexistente. */
export async function loadMemory(db: SupabaseClient, ws: string, companyId: string, today: string) {
  const company = ok<{ id: string; name: string } | null>(
    await db.from("companies").select("id,name").eq("workspace_id", ws).eq("id", companyId).maybeSingle());
  if (!company) return null;
  const by = async <T>(table: string, columns: string, order: string, column = "company_id", values: string[] = [companyId]) =>
    values.length ? ok<T[]>(await db.from(table).select(columns).eq("workspace_id", ws).in(column, values)
      .order(order, { ascending: false }).limit(100)) : [];
  type Opp = { id: string; title: string; created_at: string; next_action: string | null; next_action_at: string | null };
  const opps = await by<Opp>("opportunities", "id,title,created_at,next_action,next_action_at", "created_at");
  const oppIds = opps.map((o) => o.id);
  const [facts, off, past, signals, contacts, parts, activities, tasks, quotes, actions] = await Promise.all([
    listFacts(db, ws, companyId), memoryDisabled(db, ws, companyId),
    by<{ ordered_on: string; item: string; quantity: number | null; amount_cents: number | null; event_name: string | null }>(
      "past_orders", "ordered_on,item,quantity,amount_cents,event_name", "ordered_on"),
    by<{ description: string; created_at: string; occurs_on: string | null; source_url: string | null; status: string }>(
      "signals", "description,created_at,occurs_on,source_url,status", "created_at"),
    by<{ id: string; name: string; whatsapp_permission: string; job_title: string | null; email: string | null; phone: string | null; created_at: string }>(
      "contacts", "id,name,whatsapp_permission,job_title,email,phone,created_at", "created_at"),
    by<{ event_id: string; role: string }>("participations", "event_id,role", "event_id"),
    by<{ kind: string; occurred_at: string; opportunity_id: string }>("activities", "kind,occurred_at,opportunity_id", "occurred_at", "opportunity_id", oppIds),
    by<{ title: string; created_at: string; done_at: string | null; opportunity_id: string }>("tasks", "title,created_at,done_at,opportunity_id", "created_at", "opportunity_id", oppIds),
    by<{ id: string; number: number; created_at: string; opportunity_id: string }>("quotes", "id,number,created_at,opportunity_id", "created_at", "opportunity_id", oppIds),
    by<{ id: string; kind: string; title: string; due_on: string; basis: string; status: string }>(
      "retention_actions", "id,kind,title,due_on,basis,status", "due_on"),
  ]);
  // Contato suprimido ou que pediu para sair não aparece; e-mail e telefone nunca vão para a linha do tempo.
  const channels = contacts.flatMap((c) => [
    ...(c.email ? suppressionValues("email", c.email) : []), ...(c.phone ? suppressionValues("phone", c.phone) : [])]);
  const suppressed = new Set<string>();
  for (const part of chunks(channels))
    for (const s of ok<{ value: string }[]>(await db.from("suppressions").select("value").eq("workspace_id", ws).in("value", part))) suppressed.add(s.value);
  const authorized = contacts.filter((c) => c.whatsapp_permission !== "opted_out"
    && ![...(c.email ? suppressionValues("email", c.email) : []), ...(c.phone ? suppressionValues("phone", c.phone) : [])].some((v) => suppressed.has(v)));
  const attachments = await by<{ file_name: string; created_at: string; opportunity_id: string }>(
    "attachments", "file_name,created_at,opportunity_id", "created_at", "opportunity_id", oppIds);
  // Documentos de contas conectadas: o RLS só mostra à gestão.
  const linked = await db.from("connector_items").select("title,occurred_at,created_at,erased_at,removed_at")
    .eq("workspace_id", ws).eq("company_id", companyId).eq("kind", "file").order("created_at", { ascending: false }).limit(100);
  if (linked.error && !missingTable(linked.error) && linked.error.code !== "42703") throw new Error(linked.error.message);
  const documents = ((linked.data ?? []) as { title: string; occurred_at: string | null; created_at: string; erased_at: string | null; removed_at: string | null }[])
    .filter((d) => !d.erased_at && !d.removed_at);
  const [events, versions, conversations, valid] = await Promise.all([
    by<{ id: string; name: string; starts_on: string | null; url: string | null }>("events", "id,name,starts_on,url", "starts_on", "id", parts.map((p) => p.event_id)),
    by<{ quote_id: string; version: number; status: string; total_cents: number; created_at: string;
      items: { description?: string; quantity?: number }[] }>(
      "quote_versions", "quote_id,version,status,total_cents,created_at,items", "version", "quote_id", quotes.map((q) => q.id)),
    // Só a existência e a data; o conteúdo continua no atendimento.
    by<{ id: string; created_at: string; status: string }>("conversations", "id,created_at,status", "created_at", "contact_id", contacts.map((c) => c.id)),
    loadOpportunities(db, ws, `company_id.eq.${company.id}`),
  ]);
  const day = (v: string | Date | null) => (v ? new Date(v).toISOString().slice(0, 10) : "");
  const timeline: TimelineItem[] = [
    ...past.map((p) => ({ at: day(p.ordered_on), href: null,
      label: `Compra: ${p.quantity ?? "?"} × ${p.item}${p.event_name ? ` (${p.event_name})` : ""}${p.amount_cents ? ` · ${brl(p.amount_cents)}` : ""}` })),
    ...signals.map((s) => ({ at: day(s.occurs_on ?? s.created_at), label: `Sinal: ${s.description}`, href: s.source_url })),
    ...events.map((e) => ({ at: day(e.starts_on), label: `Evento: ${e.name}`, href: e.url })),
    ...opps.map((o) => ({ at: day(o.created_at), label: `Oportunidade: ${o.title}`, href: `/funil/${o.id}` })),
    ...activities.map((a) => ({ at: day(a.occurred_at), label: `Atividade: ${a.kind}`, href: `/funil/${a.opportunity_id}` })),
    ...tasks.map((t) => ({ at: day(t.created_at), label: `Tarefa: ${t.title}${t.done_at ? " (feita)" : ""}`, href: `/funil/${t.opportunity_id}` })),
    ...quotes.flatMap((q) => versions.filter((v) => v.quote_id === q.id && v.status !== "draft").map((v) => ({
      at: day(v.created_at), label: `Proposta nº ${q.number} v${v.version} (${v.status}) · ${brl(Number(v.total_cents))}`, href: `/cotacoes/${q.id}` }))),
    ...attachments.map((a) => ({ at: day(a.created_at), label: `Documento anexado: ${a.file_name}`, href: `/funil/${a.opportunity_id}` })),
    ...documents.map((d) => ({ at: day(d.occurred_at ?? d.created_at), label: `Documento conectado: ${d.title}`, href: null })),
    ...authorized.map((c) => ({ at: day(c.created_at), label: `Contato: ${c.name}${c.job_title ? ` (${c.job_title})` : ""}`, href: null })),
    ...conversations.map((c) => ({ at: day(c.created_at), label: "Conversa no atendimento", href: "/atendimento" })),
  ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 80);

  // Realizado: vendas válidas (regra dos relatórios) mais compras importadas que não sejam a mesma venda.
  const sales = await loadSales(db, ws, valid.opps.filter((o) => o.won_at).map((o) => o.id));
  const orders = valid.opps.filter((o) => isOrder(o, sales) && sales.has(o.id));
  const orderIds = new Set(orders.map((o) => o.id));
  const radar = quotes.filter((q) => orderIds.has(q.opportunity_id)).flatMap((q) => {
    const v = versions.filter((x) => x.quote_id === q.id && x.status === "approved").sort((a, b) => b.version - a.version)[0];
    return v ? [{ companyId, orderedOn: day(v.created_at), deliveredOn: today, items: v.items.map((x) => x.description ?? ""),
      quantity: v.items.reduce((s, x) => s + Number(x.quantity ?? 0), 0), amountCents: Number(v.total_cents) }] : [];
  });
  const imported = past.map((p) => ({ companyId, on: day(p.ordered_on), item: p.item, quantity: p.quantity,
    amountCents: p.amount_cents === null ? null : Number(p.amount_cents), marginCents: null, eventName: null, artReference: null }));
  const repeated = new Set(matchImported(imported, radar).same.map((m) => m.past));
  const realizedCents = imported.reduce((s, p, i) => s + (repeated.has(i) ? 0 : p.amountCents ?? 0), 0)
    + orders.reduce((s, o) => s + sales.get(o.id)!.netCents, 0);
  // Estimado: última versão publicada ainda sem aceite, fora de perdidas, testes e duplicadas.
  const open = new Set(valid.opps.filter((o) => !o.loss_reason).map((o) => o.id));
  const estimatedCents = quotes.filter((q) => open.has(q.opportunity_id)).reduce((s, q) => {
    const last = versions.filter((v) => v.quote_id === q.id && v.status !== "draft").sort((a, b) => b.version - a.version)[0];
    return s + (last?.status === "published" ? Number(last.total_cents) : 0);
  }, 0);
  const all = facts ?? [];
  const current = all.filter((f) => usable(f, today));
  const months = [...new Set(past.map((p) => day(p.ordered_on).slice(5, 7)))].sort();
  const next = opps.filter((o) => o.next_action).sort((a, b) => day(a.next_action_at).localeCompare(day(b.next_action_at)))[0];
  const summary = [
    past.length ? `${past.length} compra(s) registrada(s); a mais recente em ${date(day(past[0].ordered_on))}: ${past[0].quantity ?? "?"} × ${past[0].item}.` : "Sem compras registradas.",
    months.length ? `Meses com compra: ${months.join(", ")}.` : "",
    `Realizado: ${brl(realizedCents)}. Estimado em aberto: ${brl(estimatedCents)}.`,
    ...current.map((f) => `${KINDS[f.kind]} (${f.key}): ${f.value}`),
    all.some((f) => f.status === "contested") ? "Há informações contraditórias aguardando correção." : "",
    next ? `Próxima ação: ${next.next_action}.` : "",
  ].filter(Boolean);
  return {
    company, facts: all, unavailable: facts === null, disabled: off ?? { company: false, workspace: false }, timeline, summary,
    realizedCents, estimatedCents, contacts,
    repurchase: actions.filter((a) => a.status === "open" && (a.kind === "repurchase" || a.kind === "occasion")),
  };
}

/** Alerta de recompra/ocasião -> oportunidade em triagem e tarefa. Não presume contratação nem envia nada. */
export async function suggestOpportunity(db: SupabaseClient, ws: string, companyId: string, actionId: string):
  Promise<{ opportunityId: string; created: boolean } | { error: string }> {
  const a = ok<{ kind: string; title: string; basis: string; due_on: string; status: string; dedupe_key: string } | null>(
    await db.from("retention_actions").select("kind,title,basis,due_on,status,dedupe_key")
      .eq("workspace_id", ws).eq("company_id", companyId).eq("id", actionId).maybeSingle());
  if (!a || a.status !== "open" || !["repurchase", "occasion"].includes(a.kind)) return { error: "Alerta indisponível." };
  if (await isProtected(db, ws, companyId)) return { error: "Conta protegida: nova prospecção bloqueada." };
  const opp = await createOpportunity(db, ws, {
    title: a.title.slice(0, 200), signal: "observed_participation", companyId, origin: { channel: "manual" },
    signalReason: `Sugestão por histórico (não é interesse confirmado): ${a.basis}`.slice(0, 500), dedupeKey: `retention:${a.dedupe_key}`,
  });
  if (opp.blocked) return { error: "Conta protegida: nova prospecção bloqueada." };
  if (opp.created) ok(await db.from("opportunities").update({ needs_triage: true }).eq("workspace_id", ws).eq("id", opp.id));
  // Mesma chave da rotina de retenção: nunca há duas tarefas para o mesmo alerta.
  const task = await db.from("tasks").insert({
    workspace_id: ws, opportunity_id: opp.id, title: a.title.slice(0, 200), kind: "retention", dedupe_key: taskKey(a.dedupe_key),
    due_at: `${new Date(a.due_on).toISOString().slice(0, 10)}T12:00:00-03:00`,
  });
  if (task.error?.code === "23505") {
    ok(await db.from("tasks").update({ opportunity_id: opp.id }).eq("workspace_id", ws)
      .eq("dedupe_key", taskKey(a.dedupe_key)).is("opportunity_id", null));
  } else if (task.error) throw new Error(task.error.message);
  return { opportunityId: opp.id, created: opp.created };
}
