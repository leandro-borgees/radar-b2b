/**
 * Contatos de uma empresa a partir do site dela. Respeita robots.txt e não passa por bloqueios.
 * Pesquisa (research), avaliação (assess) e gravação (saveContacts, saveEvidence, saveCompany) ficam
 * separadas para o job e o agente usarem as mesmas regras.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllowed } from "@/modules/radar/collect";
import { normalizeDomain } from "@/modules/radar/match";
import { phoneVariants } from "@/modules/whatsapp/conversations";
import {
  CONTACT_COLUMNS, DEPARTMENT_LABEL, departmentOf, isUsable, needsEnrichment, type Contact, type Department, type Kind, type Status,
} from "./classify";
import { contactPages, hits, officialSite, type Hit } from "./extract";
import { isSuppressed } from "./suppression";
import { checkDomain, judgeEmail, judgePhone, systemDns, type Dns, type DomainCheck, type Verdict } from "./validate";

export type Fetcher = (url: string) => Promise<{ url: string; text: string }>;
export type Found = {
  domain: string; reached: boolean; email: string | null; phone: string | null; phones: string[];
  source: string; hits: Hit[]; siteCnpjs: string[];
};
export type Deps = { get?: Fetcher; dns?: Dns };

const MAX_EMAILS = 5, MAX_PHONES = 3;
const tryGet = (get: Fetcher, url: string) => get(url).catch(() => null);
const must = <T>(r: { data: T; error: { message: string } | null }) => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};

export async function lookup(company: { domain: string | null; pages: string[] }, get: Fetcher = fetchAllowed): Promise<Found | null> {
  let domain = company.domain;
  for (const page of domain ? [] : company.pages.slice(0, 2)) {
    const res = await tryGet(get, page);
    if (res && (domain = officialSite(res.text, res.url))) break;
  }
  if (!domain) return null;
  const home = await tryGet(get, `https://${domain}/`) ?? await tryGet(get, `https://www.${domain}/`);
  if (!home) return { domain, reached: false, email: null, phone: null, phones: [], source: `https://${domain}/`, hits: [], siteCnpjs: [] };
  const pages = [home];
  for (const url of contactPages(home.text, home.url)) {
    const res = await tryGet(get, url);
    if (res) pages.push(res);
  }
  // Página de contato primeiro: é a que a empresa indica para ser procurada.
  pages.reverse();
  const found = hits(pages, domain);
  const tel = found.filter((h) => h.field === "phone").map((h) => h.value);
  const cnpjs = pages.flatMap((p) => p.text.match(/\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/g) ?? []).map((c) => c.replace(/\D/g, ""));
  return {
    domain, reached: true, email: found.find((h) => h.field === "email")?.value ?? null, phone: tel[0] ?? null, phones: tel,
    source: pages[0].url, hits: found, siteCnpjs: [...new Set(cnpjs)],
  };
}

export type Target = { id: string; domain: string | null; document: string | null; site_url: string | null; enriched_at?: string | null; pages: string[] };

export async function loadTarget(db: SupabaseClient, ws: string, companyId: string): Promise<Target | null> {
  const company = must(await db.from("companies").select("id,domain,document,site_url,enriched_at").eq("workspace_id", ws).eq("id", companyId).maybeSingle());
  if (!company) return null;
  const seen = must(await db.from("participations").select("evidence_url").eq("workspace_id", ws).eq("company_id", companyId).limit(5));
  return { ...(company as Omit<Target, "pages">), pages: (seen ?? []).flatMap((p) => p.evidence_url ?? []) };
}

export type Loaded = Contact & { lastSeen: string | null };
type Seen = { contact_id: string; observed_at: string; method: string };

/** Só observação na fonte ou revisão contam: refazer a validação técnica não rejuvenesce o contato. */
export const withLastSeen = <T extends { id: string }>(rows: T[], evidence: Seen[]): (T & { lastSeen: string | null })[] => {
  const last = new Map<string, string>();
  for (const e of evidence) {
    if (e.method.startsWith("validação técnica")) continue;
    const at = last.get(e.contact_id);
    if (!at || Date.parse(e.observed_at) > Date.parse(at)) last.set(e.contact_id, e.observed_at);
  }
  return rows.map((r) => ({ ...r, lastSeen: last.get(r.id) ?? null }));
};

/** Contatos da empresa com a data da última observação (evidência). */
export async function loadContacts(db: SupabaseClient, ws: string, companyId: string): Promise<Loaded[]> {
  const rows = (must(await db.from("contacts").select(CONTACT_COLUMNS).eq("workspace_id", ws).eq("company_id", companyId).limit(200)) ?? []) as unknown as Contact[];
  if (!rows.length) return [];
  const seen = (must(await db.from("contact_evidence").select("contact_id,observed_at,method").eq("workspace_id", ws)
    .in("contact_id", rows.map((r) => r.id)).order("observed_at", { ascending: false }).limit(1000)) ?? []) as Seen[];
  return withLastSeen(rows, seen);
}

const domainCache = (dns: Dns) => {
  const cache = new Map<string, Promise<DomainCheck>>();
  return (d: string) => cache.get(d) ?? cache.set(d, checkDomain(d, dns)).get(d)!;
};

export type Item = {
  hit: Hit; verdict: Verdict; existingId: string | null;
  action: "insert" | "update" | "observe" | "skip"; status: Status; note: string;
};
export type Findings = { domain: string | null; reached: boolean; source: string | null; items: Item[]; conflicts: string[] };

/** Só leitura: valida cada valor e decide o que fazer com ele. */
export async function assess(db: SupabaseClient, ws: string, target: Target, found: Found | null, dns: Dns = systemDns()): Promise<Findings> {
  if (!found) return { domain: target.domain, reached: false, source: null, items: [], conflicts: [] };
  const conflicts: string[] = [];
  if (!target.domain) {
    const taken = must(await db.from("companies").select("id").eq("workspace_id", ws).ilike("domain", found.domain).limit(1));
    if (taken?.length) conflicts.push(`O domínio ${found.domain} já pertence a outra empresa cadastrada.`);
  }
  const doc = target.document ?? "";
  if (doc.length === 14 && found.siteCnpjs.length && !found.siteCnpjs.some((c) => c.slice(0, 8) === doc.slice(0, 8))) {
    conflicts.push("O CNPJ publicado no site é diferente do cadastrado.");
  }
  const current = await loadContacts(db, ws, target.id);
  const check = domainCache(dns);
  const picked = [...found.hits.filter((h) => h.field === "email").slice(0, MAX_EMAILS), ...found.hits.filter((h) => h.field === "phone").slice(0, MAX_PHONES)];
  const items: Item[] = [];
  for (const hit of picked) {
    const verdict = hit.field === "email"
      ? judgeEmail(hit.value, found.domain, await check(hit.value.split("@")[1])) : judgePhone(hit.value);
    const values = hit.field === "email" ? [hit.value] : phoneVariants(hit.value);
    const mine = current.find((c) => (hit.field === "email" ? c.email?.toLowerCase() === hit.value : c.phone !== null && values.includes(c.phone)));
    const item: Item = { hit, verdict, existingId: mine?.id ?? null, action: "insert", status: verdict.status, note: verdict.note };
    const blocked = await isSuppressed(db, ws, hit.field === "email" ? "email" : "phone", hit.value);
    if (mine) {
      // Decisão humana e "não elegível" não são revertidos por uma coleta.
      if (mine.validation_level === "human" && mine.status !== "validated") item.action = "skip";
      else if (mine.status === "validated" || mine.status === "ineligible") item.action = "observe";
      else item.action = "update";
      if (blocked && item.action === "update") item.status = "ineligible";
    } else if (blocked) {
      Object.assign(item, { action: "skip", note: "valor suprimido" });
    } else {
      // Outra empresa (ou contato sem empresa) já usa o valor: não se escolhe o dono sozinho.
      const other = hit.field === "email"
        ? must(await db.from("contacts").select("id").eq("workspace_id", ws).ilike("email", hit.value.replace(/[\\%_]/g, "\\$&")).limit(1))
        : must(await db.from("contacts").select("id").eq("workspace_id", ws).in("phone", values).limit(1));
      if (other?.length) {
        conflicts.push(`${hit.value} já está cadastrado em outro contato.`);
        // Telefone é único na operação: não há como gravar um segundo.
        if (hit.field === "phone") Object.assign(item, { action: "skip", note: "telefone de outro contato" });
        else Object.assign(item, { status: verdict.status === "invalid" ? "invalid" : "discovered", note: "também usado em outro contato" });
      }
    }
    items.push(item);
  }
  if (conflicts.length) {
    for (const i of items) if (i.status === "probable") Object.assign(i, { status: "discovered", verdict: { ...i.verdict, confidence: Math.min(30, i.verdict.confidence) } });
  }
  return { domain: found.domain, reached: found.reached, source: found.source, items, conflicts: [...new Set(conflicts)] };
}

export type EvidenceRow = {
  workspace_id: string; contact_id: string; field: "email" | "phone" | "name" | "job_title" | "department";
  value: string; source_url: string | null; method: string; confidence: number | null;
};
const METHOD: Record<Hit["method"], string> = { mailto: "link mailto", tel: "link tel", wa_link: "link de WhatsApp publicado", text: "texto da página" };

function identity(hit: Hit): { kind: Kind; department: Department | null; name: string } {
  if (hit.field === "email") {
    const department = departmentOf(hit.value);
    return department ? { kind: "department_email", department, name: `E-mail de ${DEPARTMENT_LABEL[department]}` }
      : { kind: "general", department: null, name: "Contato geral" };
  }
  // Link de WhatsApp publicado é só um telefone: permissão nunca é presumida.
  return hit.commercial ? { kind: "commercial_phone", department: null, name: "Telefone comercial" }
    : { kind: "general", department: null, name: "Contato geral" };
}

export async function saveContacts(db: SupabaseClient, ws: string, companyId: string, f: Findings) {
  const now = new Date().toISOString();
  const evidence: EvidenceRow[] = [];
  let created = 0, updated = 0;
  for (const item of f.items) {
    if (item.action === "skip") continue;
    const { hit, verdict } = item;
    const state = {
      status: item.status, confidence: verdict.confidence,
      validation_level: verdict.checked ? "technical" : null, validated_at: verdict.checked ? now : null,
    };
    let id = item.existingId;
    if (item.action === "insert") {
      const who = identity(hit);
      const saved = await db.from("contacts").insert({
        workspace_id: ws, company_id: companyId, ...who, [hit.field]: hit.value,
        source: `Site: ${hit.pageUrl}`.slice(0, 120), ...state,
      }).select("id").single();
      if (saved.error) {
        if (saved.error.code === "23505") continue;
        throw new Error(saved.error.message);
      }
      id = saved.data.id as string;
      created++;
    } else if (item.action === "update" && id) {
      // Verificação inconclusiva não muda o estado que já existia.
      if (verdict.checked || item.status === "ineligible") {
        const row = must(await db.from("contacts").select("email,phone,status").eq("workspace_id", ws).eq("id", id).maybeSingle());
        // Registro com e-mail e telefone não é derrubado por um canal só.
        if (!((item.status === "invalid" || item.status === "ineligible") && row?.email && row?.phone)) {
          must(await db.from("contacts").update(state).eq("workspace_id", ws).eq("id", id));
          updated++;
        }
      }
    }
    if (id) {
      evidence.push({
        workspace_id: ws, contact_id: id, field: hit.field, value: hit.value, source_url: hit.pageUrl,
        method: `${METHOD[hit.method]}; ${item.note}`, confidence: verdict.confidence,
      });
    }
  }
  return { created, updated, evidence };
}

export async function saveEvidence(db: SupabaseClient, rows: EvidenceRow[]) {
  if (rows.length) must(await db.from("contact_evidence").insert(rows));
}

/** Atualiza domínio, site e situação do enriquecimento. Sempre registra a tentativa. */
export async function saveCompany(db: SupabaseClient, ws: string, target: Target, f: Findings) {
  const contacts = await loadContacts(db, ws, target.id);
  const usable = contacts.filter((c) => isUsable(c));
  const status = f.conflicts.length ? "review"
    : !usable.length ? "not_found"
    : (target.domain || f.domain) && usable.some((c) => c.email) && usable.some((c) => c.phone) ? "complete" : "partial";
  const patch: Record<string, unknown> = { enrichment_status: status, enriched_at: new Date().toISOString() };
  if (!target.site_url && f.reached && f.domain) patch.site_url = `https://${f.domain}/`;
  if (!target.domain && f.domain && normalizeDomain(f.domain)) {
    // Domínio já usado por outra empresa fica de fora (já registrado como conflito).
    const saved = await db.from("companies").update({ domain: f.domain }).eq("workspace_id", ws).eq("id", target.id);
    if (saved.error && saved.error.code !== "23505") throw new Error(saved.error.message);
    if (saved.error) delete patch.site_url;
  }
  must(await db.from("companies").update(patch).eq("workspace_id", ws).eq("id", target.id));
  return status;
}

/**
 * Refaz a validação técnica dos contatos já gravados. Não toca no que uma pessoa decidiu
 * nem em "não elegível"; DNS inconclusivo não altera nada.
 */
export async function revalidate(db: SupabaseClient, ws: string, companyId: string, dns: Dns = systemDns()) {
  const company = must(await db.from("companies").select("domain").eq("workspace_id", ws).eq("id", companyId).maybeSingle());
  const check = domainCache(dns);
  const evidence: EvidenceRow[] = [];
  let changed = 0;
  for (const c of await loadContacts(db, ws, companyId)) {
    if (c.validation_level === "human" || c.status === "ineligible" || c.status === "outdated") continue;
    const verdicts: { field: "email" | "phone"; value: string; v: Verdict; blocked: boolean }[] = [];
    if (c.email) {
      const host = c.email.split("@")[1]?.toLowerCase();
      verdicts.push({ field: "email", value: c.email, blocked: await isSuppressed(db, ws, "email", c.email),
        v: judgeEmail(c.email.toLowerCase(), (company?.domain as string | null) ?? null, host ? await check(host) : "none") });
    }
    if (c.phone) verdicts.push({ field: "phone", value: c.phone, v: judgePhone(c.phone), blocked: await isSuppressed(db, ws, "phone", c.phone) });
    if (!verdicts.length) continue;
    const open = verdicts.filter((x) => !x.blocked);
    // Melhor canal decide o estado do registro.
    const best = [...open].sort((a, b) => b.v.confidence - a.v.confidence)[0];
    const status: Status = !open.length ? "ineligible" : best.v.status;
    if (status !== "ineligible" && (!best.v.checked || verdicts.some((x) => !x.v.checked))) continue;
    // Contatos sem verificação anterior são avaliados uma vez; repetir não gera evidência nova.
    if (status === c.status && c.validation_level === "technical") continue;
    must(await db.from("contacts").update({
      status, confidence: best?.v.confidence ?? 0, validation_level: "technical", validated_at: new Date().toISOString(),
    }).eq("workspace_id", ws).eq("id", c.id));
    changed++;
    for (const x of verdicts) {
      evidence.push({ workspace_id: ws, contact_id: c.id, field: x.field, value: x.value, source_url: null,
        method: `validação técnica; ${x.blocked ? "valor suprimido" : x.v.note}`, confidence: x.v.confidence });
    }
  }
  await saveEvidence(db, evidence);
  return changed;
}

export type Result = { searched: boolean; created: number; updated: number; status: string | null; conflicts: string[] };

/**
 * Revalida o que existe e, se faltar e-mail ou telefone aproveitável (ou force), consulta o site.
 * A existência de um registro ruim não impede a nova busca.
 */
export async function findContact(db: SupabaseClient, ws: string, companyId: string, deps: Deps & { force?: boolean } = {}): Promise<Result> {
  const none: Result = { searched: false, created: 0, updated: 0, status: null, conflicts: [] };
  const target = await loadTarget(db, ws, companyId);
  if (!target) return none;
  const dns = deps.dns ?? systemDns();
  await revalidate(db, ws, companyId, dns);
  const current = await loadContacts(db, ws, companyId);
  // Gravação interrompida: os contatos podem existir sem a fonte, então a busca é refeita.
  const interrupted = target.enriched_at !== null && Date.parse(target.enriched_at ?? "") === 0;
  if (!deps.force && !interrupted && !needsEnrichment(current)) {
    // Registra a passada para a empresa não voltar a ocupar o próximo lote.
    must(await db.from("companies").update({ enriched_at: new Date().toISOString() }).eq("workspace_id", ws).eq("id", companyId));
    return none;
  }
  const found = await lookup({ domain: target.domain, pages: target.pages }, deps.get);
  const findings = await assess(db, ws, target, found, dns);
  // saveCompany troca esta marca pela data real quando contatos e evidências terminam de ser gravados.
  must(await db.from("companies").update({ enriched_at: new Date(0).toISOString() }).eq("workspace_id", ws).eq("id", companyId));
  const saved = await saveContacts(db, ws, companyId, findings);
  await saveEvidence(db, saved.evidence);
  const status = await saveCompany(db, ws, target, findings);
  return { searched: true, created: saved.created, updated: saved.updated, status, conflicts: findings.conflicts };
}
