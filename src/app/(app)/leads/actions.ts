"use server";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { COMMERCIAL } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import { uuid } from "@/modules/crm/schemas";
import { ensureStages, moveStage } from "@/modules/crm/service";
import { registerContact } from "@/modules/cadence/service";
import { rescore } from "@/modules/scoring/service";
import { hasContact } from "@/modules/leads/lead";

export async function markApproached(form: FormData) {
  const ctx = await requireContext(COMMERCIAL);
  const id = uuid.parse(form.get("id"));
  const opp = await ctx.supabase.from("opportunities").select("company_id,contact_id").eq("workspace_id", ctx.workspace.id).eq("id", id).maybeSingle();
  if (opp.error || !opp.data) return fail(`/leads/${id}`, "Lead não encontrado.");
  const [byCompany, direct] = await Promise.all([
    opp.data.company_id
      ? ctx.supabase.from("contacts").select("email,phone,status,whatsapp_permission").eq("workspace_id", ctx.workspace.id).eq("company_id", opp.data.company_id)
      : Promise.resolve({ data: [] }),
    opp.data.contact_id
      ? ctx.supabase.from("contacts").select("email,phone,status,whatsapp_permission").eq("workspace_id", ctx.workspace.id).eq("id", opp.data.contact_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  const contacts = [...(byCompany.data ?? []), ...(direct.data ? [direct.data] : [])];
  if (!hasContact(contacts)) return fail(`/leads/${id}`, "Só dá para marcar abordado com um contato registrado.");
  const note = String(form.get("note") ?? "").trim().slice(0, 500) || "Marcado como abordado na tela de leads.";
  await registerContact(ctx.supabase, ctx.workspace.id, id, note);
  await rescore(ctx.supabase, ctx.workspace.id, [id]);
  done(`/leads/${id}`, "Lead marcado como abordado.");
}

export async function markAnswered(form: FormData) {
  const ctx = await requireContext(COMMERCIAL);
  const id = uuid.parse(form.get("id"));
  const { error } = await ctx.supabase.from("opportunities")
    .update({ first_response_at: new Date().toISOString() }).eq("workspace_id", ctx.workspace.id).eq("id", id).is("first_response_at", null);
  if (error) return fail(`/leads/${id}`, "Não foi possível marcar a resposta.");
  done(`/leads/${id}`, "Lead marcado como respondido.");
}

export async function recalculateAll() {
  const ctx = await requireContext(COMMERCIAL);
  const { data, error } = await ctx.supabase.from("opportunities").select("id").eq("workspace_id", ctx.workspace.id);
  if (error) return fail("/leads", "Não foi possível recalcular a chance.");
  await rescore(ctx.supabase, ctx.workspace.id, data.map((o) => o.id));
  done("/leads", `Chance recalculada para ${data.length} oportunidade(s).`);
}

export async function discardLead(form: FormData) {
  const ctx = await requireContext(COMMERCIAL);
  const id = uuid.parse(form.get("id"));
  const reason = String(form.get("reason") ?? "").trim().slice(0, 500) || "Descartado na tela de leads";
  const stages = await ensureStages(ctx.supabase, ctx.workspace.id);
  const lost = stages.find((s) => s.kind === "lost");
  if (!lost) return fail(`/leads/${id}`, "Não há etapa de perda configurada.");
  try {
    await moveStage(ctx.supabase, adminClient(), ctx.workspace.id, id, lost.name, reason);
  } catch (e) {
    return fail(`/leads/${id}`, e instanceof Error ? e.message : "Não foi possível descartar o lead.");
  }
  done("/leads", "Lead descartado.");
}
