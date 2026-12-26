/** Gravação de editais, alertas e vínculo com o CRM. Nenhuma proposta ou lance é enviado. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { date } from "@/lib/format";
import { createOpportunity, upsertCompany } from "@/modules/crm/service";
import { fetchDetail, refFromUrl, type Published } from "./pncp";
import {
  changesOf, CLOSING_MARK, daysLeft, DEFAULT_TERMS, diffTender, documentsOf, FIELD_LABEL, isNotice, KINDS, requirementsOf, unknownsOf,
  type Change, type Item,
} from "./rules";

export const TERMS_KEY = "search_terms";
export const ALERT_DAYS = 5;
const FIELDS = "id,external_id,kind,agency,object,items,requirements,estimated_cents,closes_at,url,status,eligibility,opportunity_id,changes,city,state";

export type Tender = {
  id: string; external_id: string; kind: string; agency: string; object: string; items: unknown; requirements: unknown;
  estimated_cents: number | null; closes_at: string | null; url: string; status: string; eligibility: string;
  opportunity_id: string | null; changes: unknown; city: string | null; state: string | null;
};

export async function loadTerms(db: SupabaseClient, workspaceId: string): Promise<string[]> {
  const { data, error } = await db.from("agent_memory").select("value").eq("workspace_id", workspaceId)
    .eq("agent", "tenders").eq("key", TERMS_KEY).maybeSingle();
  if (error) throw new Error(error.message);
  const value = data?.value;
  return Array.isArray(value) && value.length ? value.map(String) : DEFAULT_TERMS;
}

/** Último dia de contratos e atas já varrido por inteiro (compartilhado entre a agenda e o agente). */
export const EXTRAS_DONE_KEY = "extras_done_to";
const MAX_CATCH_UP = 7;

/** Janela até `yesterday`, retomando os dias que ficaram sem varredura (no máximo uma semana). */
export async function extrasWindow(db: SupabaseClient, workspaceId: string, yesterday: string) {
  const { data, error } = await db.from("agent_memory").select("value").eq("workspace_id", workspaceId)
    .eq("agent", "tenders").eq("key", EXTRAS_DONE_KEY).maybeSingle();
  if (error) throw new Error(error.message);
  const shift = (day: string, n: number) => new Date(Date.parse(day) + n * 86_400_000).toISOString().slice(0, 10);
  const done = typeof data?.value === "string" ? data.value : null;
  if (!done || done >= yesterday) return { from: yesterday, to: yesterday };
  const next = shift(done, 1), floor = shift(yesterday, 1 - MAX_CATCH_UP);
  return { from: next > floor ? next : floor, to: yesterday };
}

export async function markExtrasDone(db: SupabaseClient, workspaceId: string, to: string) {
  const { error } = await db.from("agent_memory").upsert(
    { workspace_id: workspaceId, agent: "tenders", key: EXTRAS_DONE_KEY, value: to, source: "varredura do PNCP", updated_at: new Date().toISOString() },
    { onConflict: "workspace_id,agent,key" });
  if (error) throw new Error(error.message);
}

/** Quem está sendo acompanhado recebe alerta. */
const followed = (t: Tender) => Boolean(t.opportunity_id) || t.status === "analyzing" || t.status === "pursuing";

async function addTask(db: SupabaseClient, workspaceId: string, t: Tender, title: string) {
  const { error } = await db.from("tasks").insert({
    workspace_id: workspaceId, opportunity_id: t.opportunity_id, title: title.slice(0, 200), due_at: new Date().toISOString(),
  });
  if (error) throw new Error(error.message);
}

async function update(db: SupabaseClient, workspaceId: string, id: string, patch: Record<string, unknown>) {
  const { error } = await db.from("public_tenders").update({ ...patch, updated_at: new Date().toISOString() }).eq("workspace_id", workspaceId).eq("id", id);
  if (error) throw new Error(error.message);
}

/** Aplica o que mudou na fonte; verificação antiga deixa de valer quando o edital muda. */
async function apply(db: SupabaseClient, workspaceId: string, old: Tender, next: Record<string, unknown>, changes: Change[]) {
  const merged = { ...old, ...next } as Tender;
  await update(db, workspaceId, old.id, {
    ...next, unknowns: unknownsOf(merged),
    ...(changes.length ? { changes: [...changesOf(old.changes), ...changes].slice(-100) } : {}),
    ...(changes.length && old.eligibility === "verified" ? { eligibility: "estimated", eligibility_checked_by: null } : {}),
  });
  if (changes.length && followed(old)) {
    await addTask(db, workspaceId, old, `${isNotice(old.kind) ? "Edital alterado" : `${KINDS[old.kind as keyof typeof KINDS]} com alteração`} (${changes.map((c) => FIELD_LABEL[c.field] ?? c.field).join(", ")}): ${old.agency}`);
  }
}

export async function saveTenders(db: SupabaseClient, workspaceId: string, found: Published[]) {
  const result = { created: 0, changed: 0 };
  const now = new Date().toISOString();
  for (const p of found) {
    const { situation, onlyUpdate, ...row } = p;
    void situation;
    const current = await db.from("public_tenders").select(FIELDS).eq("workspace_id", workspaceId).eq("external_id", p.external_id).maybeSingle();
    if (current.error) throw new Error(current.error.message);
    if (!current.data) {
      if (onlyUpdate) continue;
      const { error } = await db.from("public_tenders").insert({
        workspace_id: workspaceId, ...row, unknowns: unknownsOf({ items: [], requirements: [], ...row }),
      });
      if (!error) result.created++;
      else if (error.code !== "23505") throw new Error(error.message);
      continue;
    }
    const old = current.data as unknown as Tender;
    const changes = diffTender(old, p, now);
    // Itens do PCA chegam em páginas: acrescenta e atualiza, sem apagar os já registrados.
    let items: Item[] | undefined;
    if (p.items) {
      const before = Array.isArray(old.items) ? (old.items as Item[]) : [];
      const key = (i: Item) => `${i.number}|${i.number == null ? i.description : ""}`;
      const merged = new Map([...before, ...p.items].map((i) => [key(i), i]));
      const brief = (list: Item[]) => JSON.stringify(list.map((i) => [i.number, i.description, i.quantity]).sort());
      if (brief(before) !== brief([...merged.values()])) {
        items = [...merged.values()];
        changes.push({ at: now, field: "items", before: `${before.length} item(ns)`, after: `${items.length} item(ns)` });
      }
    }
    if (!changes.length) continue;
    await apply(db, workspaceId, old, {
      object: p.object, closes_at: p.closes_at ?? old.closes_at, estimated_cents: p.estimated_cents ?? old.estimated_cents,
      ...(items ? { items } : {}),
    }, changes);
    result.changed++;
  }
  return result;
}

export async function loadTender(db: SupabaseClient, workspaceId: string, id: string) {
  const { data, error } = await db.from("public_tenders").select(FIELDS).eq("workspace_id", workspaceId).eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return data as unknown as Tender | null;
}

/** Busca detalhe, itens e documentos no PNCP e registra o que mudou. */
export async function refreshTender(db: SupabaseClient, workspaceId: string, id: string, fetcher: typeof fetch = fetch) {
  const old = await loadTender(db, workspaceId, id);
  const ref = old && refFromUrl(old.url);
  if (!old || !ref) throw new Error("Edital sem referência do PNCP.");
  const { published: p, items, documents } = await fetchDetail(ref, fetcher);
  const now = new Date().toISOString();
  const changes: Change[] = p ? diffTender(old, p, now) : [];
  if (p?.situation && changesOf(old.changes).filter((c) => c.field === "situation").at(-1)?.after !== p.situation) {
    changes.push({ at: now, field: "situation", before: null, after: p.situation });
  }
  // Primeira carga de itens ou documentos não é alteração.
  const brief = (v: unknown) => JSON.stringify((Array.isArray(v) ? v : []).map((i) => [i.number, i.description, i.quantity]));
  const oldItems = Array.isArray(old.items) ? old.items : [];
  if (oldItems.length && items.length && brief(oldItems) !== brief(items)) {
    changes.push({ at: now, field: "items", before: `${oldItems.length} item(ns)`, after: `${items.length} item(ns)` });
  }
  const oldDocs = documentsOf(old.requirements);
  const added = documents.filter((d) => !oldDocs.some((o) => o.url === d.url));
  if (oldDocs.length && added.length) changes.push({ at: now, field: "documents", before: null, after: added.map((d) => d.title).join(", ") });
  await apply(db, workspaceId, old, {
    ...(p ? { object: p.object, closes_at: p.closes_at ?? old.closes_at, estimated_cents: p.estimated_cents ?? old.estimated_cents } : {}),
    items: items.length ? items : oldItems,
    requirements: [...(documents.length ? documents : oldDocs), ...requirementsOf(old.requirements)],
  }, changes);
  return { changes: changes.length, items: items.length, documents: documents.length };
}

/** CNPJ dos órgãos acompanhados, para consultar o PCA deles. */
export async function followedAgencies(db: SupabaseClient, workspaceId: string) {
  const { data, error } = await db.from("public_tenders").select("external_id,status,opportunity_id").eq("workspace_id", workspaceId)
    .neq("status", "discarded").order("updated_at", { ascending: false }).limit(500);
  if (error) throw new Error(error.message);
  const followedRows = (data ?? []).filter((t) => followed(t as unknown as Tender));
  return [...new Set(followedRows.map((t) => String(t.external_id).slice(0, 14)))].filter((c) => /^\w{14}$/.test(c)).sort().slice(0, 30);
}

/** Uma tarefa por data de encerramento de cada edital acompanhado. */
export async function alertClosing(db: SupabaseClient, workspaceId: string, now = new Date()) {
  const { data, error } = await db.from("public_tenders").select(FIELDS).eq("workspace_id", workspaceId)
    .gte("closes_at", now.toISOString()).lte("closes_at", new Date(now.getTime() + (ALERT_DAYS + 1) * 86_400_000).toISOString()).limit(200);
  if (error) throw new Error(error.message);
  let alerted = 0;
  for (const t of (data ?? []) as unknown as Tender[]) {
    const closes = new Date(t.closes_at!).toISOString();
    if (!followed(t) || (daysLeft(closes, now) ?? 99) > ALERT_DAYS) continue;
    if (changesOf(t.changes).some((c) => c.field === CLOSING_MARK && c.after === closes)) continue;
    await addTask(db, workspaceId, t, `Edital fecha em ${date(closes)}: ${t.agency}`);
    await update(db, workspaceId, t.id, { changes: [...changesOf(t.changes), { at: now.toISOString(), field: CLOSING_MARK, before: null, after: closes }] });
    alerted++;
  }
  return alerted;
}

export async function toOpportunity(db: SupabaseClient, workspaceId: string, id: string):
  Promise<{ id: string; created: boolean } | { blocked: true }> {
  const t = await loadTender(db, workspaceId, id);
  if (!t) throw new Error("Edital inexistente.");
  if (t.opportunity_id) return { id: t.opportunity_id, created: false };
  const notice = isNotice(t.kind);
  const what = notice ? "Licitação" : KINDS[t.kind as keyof typeof KINDS];
  const company = await upsertCompany(db, workspaceId, {
    name: t.agency, document: /^(\w{14})-/.exec(t.external_id)?.[1], city: t.city ?? undefined, state: t.state ?? undefined,
  });
  const result = await createOpportunity(db, workspaceId, {
    title: `${what}: ${t.agency}`.slice(0, 150), signal: "public_request", signalReason: `PNCP ${t.external_id}: ${t.object}`.slice(0, 500),
    companyId: company.id, origin: { channel: "tender" }, inbound: false, dedupeKey: `tender:${t.external_id}`,
  });
  if (result.blocked) return { blocked: true };
  await update(db, workspaceId, id, { opportunity_id: result.id, ...(t.status === "new" ? { status: "analyzing" } : {}) });
  if (result.created) {
    // Análise vence três dias antes do encerramento, sem ficar no passado.
    const due = t.closes_at ? Math.max(Date.now(), Date.parse(t.closes_at) - 3 * 86_400_000) : Date.now();
    const { error } = await db.from("tasks").insert({
      workspace_id: workspaceId, opportunity_id: result.id, due_at: new Date(due).toISOString(),
      title: (notice ? `Analisar edital (requisitos, capacidade e prazo): ${t.agency}` : `Analisar ${what}: ${t.agency}`).slice(0, 200),
    });
    if (error) throw new Error(error.message);
  }
  return { id: result.id, created: result.created };
}
