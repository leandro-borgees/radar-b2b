/** Ações de uma pessoa sobre contatos: revisão, edição, decisor e supressão. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { phoneVariants } from "@/modules/whatsapp/conversations";
import { decisionMakerProblem, departmentOf, type Department } from "./classify";
import { saveEvidence, type EvidenceRow } from "./find";
import { isSuppressed, suppress, type Channel } from "./suppression";

export const VERDICTS = {
  validated: "Confirmado: pertence à empresa", invalid: "Inválido ou errado", outdated: "Desatualizado", ineligible: "Não elegível",
} as const;
export type Verdict = keyof typeof VERDICTS;

const must = <T>(r: { data: T; error: { message: string; code?: string } | null }) => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};
type Row = {
  id: string; company_id: string | null; email: string | null; phone: string | null; department: string | null; kind: string;
  whatsapp_permission: string;
};
const find = async (db: SupabaseClient, ws: string, id: string) =>
  must(await db.from("contacts").select("id,company_id,email,phone,department,kind,whatsapp_permission").eq("workspace_id", ws).eq("id", id).maybeSingle()) as Row | null;

const evidenceFor = (ws: string, id: string, c: { email: string | null; phone: string | null }, method: string,
  sourceUrl: string | null, confidence: number | null): EvidenceRow[] =>
  (["email", "phone"] as const).flatMap((field) => c[field]
    ? [{ workspace_id: ws, contact_id: id, field, value: c[field]!, source_url: sourceUrl, method, confidence }] : []);

/** Libera a empresa para uma nova busca explícita. */
const reopen = async (db: SupabaseClient, ws: string, companyId: string | null) => {
  if (companyId) must(await db.from("companies").update({ enriched_at: null }).eq("workspace_id", ws).eq("id", companyId));
};

export async function reviewContact(db: SupabaseClient, ws: string, id: string, verdict: Verdict) {
  const c = await find(db, ws, id);
  if (!c) return false;
  const confidence = verdict === "validated" ? 95 : 0;
  const saved = must(await db.from("contacts").update({
    status: verdict, validation_level: "human", validated_at: new Date().toISOString(), confidence,
  }).eq("workspace_id", ws).eq("id", id).select("id"));
  if (!saved?.length) return false;
  await saveEvidence(db, evidenceFor(ws, id, c, `revisão humana: ${VERDICTS[verdict]}`, null, confidence));
  if (verdict !== "validated") await reopen(db, ws, c.company_id);
  return true;
}

/** Trocar e-mail ou telefone invalida toda verificação anterior. */
export async function editContact(db: SupabaseClient, ws: string, id: string,
  v: { name: string; job_title: string | null; email: string | null; phone: string | null; source: string }) {
  const before = await find(db, ws, id);
  if (!before) return { ok: false as const, code: undefined };
  const changed = (before.email ?? null) !== v.email || (before.phone ?? null) !== v.phone;
  const department = v.email ? departmentOf(v.email) ?? before.department : before.department;
  const reset = changed ? {
    status: "discovered", confidence: null, validation_level: null, validated_at: null, department,
    ...(before.kind === "decision_maker" ? {} : { kind: department && v.email ? "department_email" : "general" }),
  } : {};
  // A permissão pertence ao número: não acompanha um telefone diferente.
  const newNumber = (before.phone ?? null) !== v.phone && !(before.phone && v.phone && phoneVariants(before.phone).includes(v.phone));
  let permission = {};
  if (newNumber && before.whatsapp_permission === "opted_out") {
    // O descadastro continua no contato e fica também preso ao número antigo.
    if (before.phone) await suppress(db, ws, "whatsapp", before.phone, "Descadastro anterior à troca do telefone");
  } else if (newNumber && before.whatsapp_permission !== "unknown") {
    permission = { whatsapp_permission: "unknown", permission_source: null, permission_at: null };
  }
  const saved = await db.from("contacts").update({ ...v, ...reset, ...permission }).eq("workspace_id", ws).eq("id", id).select("id");
  if (saved.error || !saved.data?.length) return { ok: false as const, code: saved.error?.code };
  if (changed) await saveEvidence(db, evidenceFor(ws, id, v, `edição manual: ${v.source}`.slice(0, 200), null, null));
  return { ok: true as const };
}

/** Marca o departamento pela caixa postal e registra a origem informada de um contato recém-criado. */
export async function classifyManual(db: SupabaseClient, ws: string, id: string,
  v: { email: string | null; phone: string | null; source: string; jobTitle?: string | null }) {
  const department = v.email ? departmentOf(v.email) : null;
  const patch = { ...(department ? { department, kind: "department_email" } : {}), ...(v.jobTitle ? { job_title: v.jobTitle } : {}) };
  if (Object.keys(patch).length) must(await db.from("contacts").update(patch).eq("workspace_id", ws).eq("id", id));
  await saveEvidence(db, evidenceFor(ws, id, v, `cadastro manual: ${v.source}`.slice(0, 200), null, null));
}

/** Decisor só com nome, cargo e a página que os mostra. Devolve o problema ou o id criado. */
export async function addDecisionMaker(db: SupabaseClient, ws: string, companyId: string, v: {
  name: string; jobTitle: string; sourceUrl: string; department: Department | null; email: string | null; phone: string | null;
}): Promise<{ id: string } | { problem: string }> {
  const problem = decisionMakerProblem(v);
  if (problem) return { problem };
  const saved = await db.from("contacts").insert({
    workspace_id: ws, company_id: companyId, name: v.name.trim(), job_title: v.jobTitle.trim(), department: v.department,
    email: v.email, phone: v.phone, kind: "decision_maker", source: `Registro manual: ${v.sourceUrl}`.slice(0, 120),
  }).select("id").single();
  if (saved.error) {
    if (saved.error.code === "23505") return { problem: "Outro contato já usa este telefone." };
    throw new Error(saved.error.message);
  }
  const id = saved.data.id as string;
  const row = (field: "name" | "job_title", value: string): EvidenceRow => ({
    workspace_id: ws, contact_id: id, field, value: value.trim(), source_url: v.sourceUrl.trim(), method: "registro manual com fonte", confidence: null,
  });
  await saveEvidence(db, [row("name", v.name), row("job_title", v.jobTitle), ...evidenceFor(ws, id, v, "registro manual com fonte", v.sourceUrl.trim(), null)]);
  return { id };
}

/** Suprime um canal do contato. Se não sobrar canal de e-mail nem telefone, fica "não elegível". */
export async function suppressContact(db: SupabaseClient, ws: string, id: string, channel: Channel, reason: string) {
  const c = await find(db, ws, id);
  const value = c && (channel === "email" ? c.email : c.phone);
  if (!c || !value) return false;
  await suppress(db, ws, channel, value, reason);
  // As regras de envio olham a permissão do contato: sem isto a supressão não bloquearia o WhatsApp.
  if (channel === "whatsapp") {
    must(await db.from("contacts").update({
      whatsapp_permission: "opted_out", permission_source: reason.slice(0, 200), permission_at: new Date().toISOString(),
    }).eq("workspace_id", ws).eq("id", id));
  }
  const open = (c.email && !(await isSuppressed(db, ws, "email", c.email))) || (c.phone && !(await isSuppressed(db, ws, "phone", c.phone)));
  if (!open) must(await db.from("contacts").update({ status: "ineligible" }).eq("workspace_id", ws).eq("id", id));
  return true;
}
