"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { COMMERCIAL } from "@/lib/roles";
import { manualConnector } from "@/modules/signals/connectors";
import { acceptSignal, dismissSignal, saveSignals, type Accepted, type Choice } from "@/modules/signals/service";

const back = "/sinais";

export async function addSignal(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  let added = 0, problem = "";
  try {
    const list = await manualConnector.collect(Object.fromEntries(form));
    added = await saveSignals(supabase, workspace.id, list);
  } catch (e) {
    if (e instanceof z.ZodError) problem = e.issues[0]?.message ?? "Dados inválidos.";
    else { console.error(e); problem = "Não foi possível salvar o sinal."; }
  }
  if (problem) return fail(back, problem);
  revalidatePath(back);
  done(back, added ? "Sinal registrado." : "Esse sinal já existia.");
}

export async function accept(form: FormData) {
  const { supabase, user, workspace } = await requireContext(COMMERCIAL);
  const id = z.uuid().safeParse(form.get("id")).data;
  if (!id) return fail(back, "Sinal inválido.");
  const companyId = z.uuid().safeParse(form.get("company_id")).data;
  const choice: Choice = companyId ? { companyId } : form.get("new_company") ? "new" : null;
  let result: Accepted | null = null;
  try { result = await acceptSignal(supabase, workspace, user.id, id, choice); }
  catch (e) { console.error(e); }
  if (!result) return fail(back, "Não foi possível aceitar o sinal. Confira se o funil tem etapas configuradas.");
  revalidatePath(back);
  if (result.status === "review") return fail(`${back}?revisar=${id}&empresa=${result.candidateId}`, "Há uma empresa parecida: confirme antes de aceitar.");
  if (result.status === "blocked") return fail(back, "Conta protegida: a oportunidade não foi criada. Fale com a gestão comercial.");
  if (result.status === "gone") return fail(back, "Este sinal já foi aceito ou descartado.");
  done(`/funil/${result.opportunityId}`, "Oportunidade criada a partir do sinal.");
}

export async function dismiss(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const id = z.uuid().safeParse(form.get("id")).data;
  if (!id) return fail(back, "Sinal inválido.");
  let ok = false;
  try { ok = await dismissSignal(supabase, workspace.id, id); }
  catch (e) { console.error(e); }
  if (!ok) return fail(back, "Não foi possível descartar o sinal.");
  revalidatePath(back);
  done(back, "Sinal descartado.");
}
