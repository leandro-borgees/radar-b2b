import type { SupabaseClient } from "@supabase/supabase-js";
import { upsertCompany, upsertContact } from "@/modules/crm/service";
import type { Kind, Row, RowError } from "./mapping";
import { importProtected } from "./protected";

const literal = (s: string) => s.replace(/[\\%_]/g, "\\$&");

/** Vincula à empresa: sem documento/domínio, aceita nome idêntico se houver exatamente uma. */
async function companyFor(db: SupabaseClient, ws: string, r: Row) {
  if (!r.document && !r.domain) {
    const { data, error } = await db.from("companies").select("id").eq("workspace_id", ws)
      .ilike("name", literal(r.company!.trim())).limit(2);
    if (error) throw new Error(error.message);
    if (data?.length === 1) return { id: data[0].id as string, created: false };
  }
  return upsertCompany(db, ws, { name: r.company!, document: r.document, domain: r.domain, city: r.city, state: r.state });
}

/** upsertContact só deduplica por telefone; sem telefone, procura por e-mail ou nome na mesma empresa. */
async function contactFor(db: SupabaseClient, ws: string, r: Row, companyId: string | null) {
  if (!r.phone) {
    let q = db.from("contacts").select("id").eq("workspace_id", ws).limit(1);
    if (r.email) q = q.ilike("email", literal(r.email));
    else {
      q = q.ilike("name", literal(r.name!));
      q = companyId ? q.eq("company_id", companyId) : q.is("company_id", null);
    }
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    if (data?.length) return data[0].id as string;
  }
  // Nunca grava permissão de WhatsApp: o padrão do banco é "unknown".
  return (await upsertContact(db, ws, { name: r.name!, phone: r.phone, email: r.email, companyId, source: "import" })).id;
}

export async function importRows(db: SupabaseClient, ws: string, batchId: string, kind: Kind, rows: Row[], partnerId: string | null = null) {
  // Antes de companyFor: carteira protegida nunca vira empresa prospectável.
  if (kind === "protected") return importProtected(db, ws, rows, partnerId);
  const errors: RowError[] = [];
  let ok = 0, duplicates = 0;
  for (const r of rows) {
    try {
      const company = r.company ? await companyFor(db, ws, r) : null;
      const companyId = company?.id ?? null;
      if (kind === "accounts" && !company!.created) { duplicates++; continue; }
      const contactId = kind !== "accounts" && r.name ? await contactFor(db, ws, r, companyId) : null;
      if (kind === "orders") {
        const { data, error } = await db.from("past_orders").upsert({
          workspace_id: ws, company_id: companyId, contact_id: contactId, batch_id: batchId, ordered_on: r.date,
          item: r.item, quantity: r.quantity ?? null, event_name: r.event ?? null, art_reference: r.art ?? null,
          amount_cents: r.amountCents ?? null, external_key: r.externalKey,
        }, { onConflict: "workspace_id,external_key", ignoreDuplicates: true }).select("id");
        if (error) throw new Error(error.message);
        if (!data?.length) { duplicates++; continue; }
      }
      ok++;
    } catch (e) {
      errors.push({ line: r.line, message: e instanceof Error ? e.message.slice(0, 200) : "falha ao gravar" });
    }
  }
  return { ok, duplicates, errors };
}
