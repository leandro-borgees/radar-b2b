"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { COMMERCIAL } from "@/lib/roles";
import { approachBy } from "@/modules/radar/deadline";
import { isoDate } from "@/modules/radar/text";

async function load(form: FormData) {
  const ctx = await requireContext(COMMERCIAL);
  const id = z.uuid().safeParse(form.get("id")).data;
  const { data } = id ? await ctx.supabase.from("opportunities").select("id,events(starts_on)")
    .eq("workspace_id", ctx.workspace.id).eq("id", id).maybeSingle() : { data: null };
  if (!data) fail("/hoje", "Oportunidade não encontrada.");
  return { ...ctx, id: id!, event: data!.events as unknown as { starts_on: string | null } | null };
}

export async function savePlan(form: FormData) {
  const { supabase, workspace, user, id, event } = await load(form);
  const desired = isoDate(String(form.get("desired_delivery") ?? ""));
  const { error, data } = await supabase.from("opportunities").update({
    next_action: String(form.get("next_action") ?? "").trim().slice(0, 500) || null,
    desired_delivery: desired,
    approach_by: approachBy({ desiredDelivery: desired, eventStart: event?.starts_on, rules: workspace.commercial_rules }).date,
    ...(form.get("assume") === "on" ? { owner_id: user.id } : {}),
  }).eq("workspace_id", workspace.id).eq("id", id).select("id");
  if (error || !data?.length) fail("/hoje", "Não foi possível salvar.");
  revalidatePath("/hoje");
  done("/hoje", "Plano salvo.");
}

/** Guarda o rascunho no histórico. Nada é enviado. */
export async function saveDraft(form: FormData) {
  const { supabase, workspace, id } = await load(form);
  const body = String(form.get("body") ?? "").trim().slice(0, 4000);
  if (!body) fail("/hoje", "O rascunho está vazio.");
  const { error } = await supabase.from("activities").insert({ workspace_id: workspace.id, opportunity_id: id, kind: "draft", body });
  if (error) fail("/hoje", "Não foi possível salvar o rascunho.");
  revalidatePath("/hoje");
  done("/hoje", "Rascunho salvo. Nada foi enviado.");
}
