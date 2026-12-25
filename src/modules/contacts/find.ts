/** Busca o contato geral de uma empresa no site dela. Respeita robots.txt e não passa por bloqueios. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllowed } from "@/modules/radar/collect";
import { contactPages, emails, officialSite, phones } from "./extract";

export type Fetcher = (url: string) => Promise<{ url: string; text: string }>;
export type Found = { domain: string; email: string | null; phone: string | null; phones: string[]; source: string };

const tryGet = (get: Fetcher, url: string) => get(url).catch(() => null);

export async function lookup(company: { domain: string | null; pages: string[] }, get: Fetcher = fetchAllowed): Promise<Found | null> {
  let domain = company.domain;
  for (const page of domain ? [] : company.pages.slice(0, 2)) {
    const res = await tryGet(get, page);
    if (res && (domain = officialSite(res.text, res.url))) break;
  }
  if (!domain) return null;
  const home = await tryGet(get, `https://${domain}/`) ?? await tryGet(get, `https://www.${domain}/`);
  if (!home) return { domain, email: null, phone: null, phones: [], source: `https://${domain}/` };
  const pages = [home];
  for (const url of contactPages(home.text, home.url)) {
    const res = await tryGet(get, url);
    if (res) pages.push(res);
  }
  // Página de contato primeiro: é a que a empresa indica para ser procurada.
  pages.reverse();
  const mail = emails(pages.map((p) => p.text).join("\n"), domain);
  const tel = [...new Set(pages.flatMap((p) => phones(p.text)))];
  return { domain, email: mail[0] ?? null, phone: tel[0] ?? null, phones: tel, source: pages[0].url };
}

export async function findContact(db: SupabaseClient, workspaceId: string, companyId: string, get?: Fetcher) {
  const must = <T>(r: { data: T; error: { message: string } | null }) => { if (r.error) throw new Error(r.error.message); return r.data; };
  const company = must(await db.from("companies").select("id,domain").eq("workspace_id", workspaceId).eq("id", companyId).maybeSingle());
  if (!company) return;
  const existing = must(await db.from("contacts").select("id").eq("workspace_id", workspaceId).eq("company_id", companyId).limit(1));
  if (existing?.length) return;
  const seen = must(await db.from("participations").select("evidence_url").eq("workspace_id", workspaceId).eq("company_id", companyId).limit(5));
  const found = await lookup({ domain: company.domain, pages: (seen ?? []).flatMap((p) => p.evidence_url ?? []) }, get);
  if (!found) return;
  if (!company.domain) {
    // Domínio já usado por outra empresa fica de fora: alguém precisa conferir se é a mesma.
    const saved = await db.from("companies").update({ domain: found.domain }).eq("workspace_id", workspaceId).eq("id", companyId);
    if (saved.error && saved.error.code !== "23505") throw new Error(saved.error.message);
  }
  let phone = found.phone;
  if (phone) {
    const used = must(await db.from("contacts").select("id").eq("workspace_id", workspaceId).eq("phone", phone).maybeSingle());
    if (used) phone = null;
  }
  if (!phone && !found.email) return;
  const { error } = await db.from("contacts").insert({
    workspace_id: workspaceId, company_id: companyId, name: "Contato geral", phone, email: found.email,
    source: `Site: ${found.source}`.slice(0, 120),
  });
  if (error && error.code !== "23505") throw new Error(error.message);
}
