"use server";
import { requireContext } from "@/lib/auth";
import { today } from "@/lib/format";
import { done, fail } from "@/lib/flash";
import { COMMERCIAL } from "@/lib/roles";
import {
  addFact, CONFIDENCE, correctFact, deleteFact, KINDS, setMemoryDisabled, SOURCES, suggestOpportunity, type Kind,
} from "@/modules/companies/memory";
import { uuid } from "@/modules/crm/schemas";
import { text } from "@/modules/sales/db";

const MANAGERS = ["owner", "commercial_manager"] as const;

async function ctx(form: FormData, roles: typeof COMMERCIAL = COMMERCIAL) {
  const c = await requireContext(roles);
  const companyId = uuid.parse(text(form, "company_id"));
  return { ...c, companyId, back: `/empresas/${companyId}/memoria`, manager: (MANAGERS as readonly string[]).includes(c.role) };
}

export async function createFact(form: FormData) {
  const { supabase, workspace, companyId, back, manager } = await ctx(form);
  const kind = text(form, "kind"), sourceType = text(form, "source_type"), confidence = text(form, "confidence");
  if (!(kind in KINDS) || !(sourceType in SOURCES) || !(confidence in CONFIDENCE)) fail(back, "Preencha tipo, fonte e confiança.");
  const result = await addFact(supabase, workspace.id, {
    companyId, contactId: text(form, "contact_id") || null, kind: kind as Kind, key: text(form, "key"), value: text(form, "value"),
    sourceType: sourceType as keyof typeof SOURCES, sourceId: text(form, "source_id").slice(0, 120) || null, sourceUrl: text(form, "source_url") || null,
    eventDate: text(form, "event_date") || null, confidence: confidence as keyof typeof CONFIDENCE,
    sensitivity: manager && text(form, "sensitivity") === "restricted" ? "restricted" : "normal", expiresOn: text(form, "expires_on") || null,
  });
  if ("error" in result) fail(back, result.error);
  done(back, "Registrado.");
}

export async function fixFact(form: FormData) {
  const { supabase, workspace, back } = await ctx(form);
  const result = await correctFact(supabase, workspace.id, uuid.parse(text(form, "id")), text(form, "value"), today(workspace.timezone));
  if ("error" in result) fail(back, result.error);
  done(back, "Corrigido. O registro anterior ficou no histórico.");
}

export async function removeFact(form: FormData) {
  const { supabase, workspace, back } = await ctx(form, [...MANAGERS]);
  await deleteFact(supabase, workspace.id, uuid.parse(text(form, "id")));
  done(back, "Registro excluído.");
}

export async function toggleMemory(form: FormData) {
  const { supabase, workspace, companyId, back } = await ctx(form, [...MANAGERS]);
  await setMemoryDisabled(supabase, workspace.id, text(form, "scope") === "workspace" ? null : companyId, text(form, "disabled") === "true");
  done(back, "Configuração da memória atualizada.");
}

export async function repurchaseOpportunity(form: FormData) {
  const { supabase, workspace, companyId, back } = await ctx(form);
  const result = await suggestOpportunity(supabase, workspace.id, companyId, uuid.parse(text(form, "action_id")));
  if ("error" in result) return fail(back, result.error);
  done(back, result.created ? "Oportunidade sugerida (em triagem) e tarefa criadas. Nada foi enviado ao cliente." : "A oportunidade sugerida já existia.");
}
