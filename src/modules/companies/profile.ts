/** Perfil unificado da empresa. Consultas separadas, sempre filtradas pela operação. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { today } from "@/lib/format";
import { loadContacts } from "@/modules/contacts/find";
import { buildDossier, type DossierEvent, type DossierProduct, type DossierSignal } from "./dossier";

export type CompanyProfile = {
  id: string; name: string; trade_name: string | null; document: string | null; domain: string | null; site_url: string | null;
  city: string | null; state: string | null; neighborhood: string | null; zone: string | null; cnae: string | null;
  segment: string | null; size_band: string | null; units: number | null; aliases: string[];
  enrichment_status: string; enriched_at: string | null;
};
export const PROFILE_COLUMNS = "id,name,trade_name,document,domain,site_url,city,state,neighborhood,zone,cnae,segment,"
  + "size_band,units,aliases,enrichment_status,enriched_at";
export const ENRICHMENT_LABEL: Record<string, string> = {
  pending: "Ainda não pesquisada", partial: "Parcial", complete: "Completa", not_found: "Nada encontrado", review: "Revisar conflitos",
};

const must = <T>(r: { data: T; error: { message: string } | null }) => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};

export async function loadProfile(db: SupabaseClient, ws: string, id: string, timezone?: string) {
  const company = must(await db.from("companies").select(PROFILE_COLUMNS).eq("workspace_id", ws).eq("id", id).maybeSingle()) as unknown as CompanyProfile | null;
  if (!company) return null;
  const [contacts, parts, signals, products] = await Promise.all([
    loadContacts(db, ws, id),
    db.from("participations").select("event_id,role,evidence_url").eq("workspace_id", ws).eq("company_id", id).limit(50).then(must),
    db.from("signals").select("kind,description,status,occurs_on,source_url,expires_on,fact_level").eq("workspace_id", ws).eq("company_id", id)
      .order("created_at", { ascending: false }).limit(50).then(must),
    db.from("products").select("id,name,description,min_quantity").eq("workspace_id", ws).eq("published", true).eq("available", true)
      .order("name").limit(500).then(must),
  ]);
  const found = parts?.length
    ? must(await db.from("events").select("id,name,starts_on,url").eq("workspace_id", ws).in("id", parts.map((p) => p.event_id))) : [];
  const events: DossierEvent[] = (parts ?? []).flatMap((p) => {
    const e = found?.find((x) => x.id === p.event_id);
    return e ? [{ name: e.name, starts_on: e.starts_on, role: p.role, url: p.evidence_url ?? e.url }] : [];
  }).sort((a, b) => (b.starts_on ?? "").localeCompare(a.starts_on ?? ""));
  const input = {
    company, contacts, events, signals: (signals ?? []) as DossierSignal[], products: (products ?? []) as DossierProduct[],
    today: today(timezone),
  };
  return { ...input, dossier: buildDossier(input) };
}

export const loadDossier = async (db: SupabaseClient, ws: string, id: string) => (await loadProfile(db, ws, id))?.dossier ?? null;
