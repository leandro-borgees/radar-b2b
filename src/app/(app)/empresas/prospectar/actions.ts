"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireContext } from "@/lib/auth";
import { COMMERCIAL } from "@/lib/roles";

const back = "/empresas/prospectar";

async function setStatus(form: FormData, status: "reviewed" | "dismissed") {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const parsed = z.uuid().safeParse(form.get("id"));
  if (!parsed.success) return;
  // Idempotente: só muda quem ainda está 'new' (outro operador pode já ter mexido).
  await supabase.from("companies").update({ prospect_status: status })
    .eq("workspace_id", workspace.id).eq("id", parsed.data).eq("prospect_status", "new");
  revalidatePath(back);
}

export async function markReviewed(form: FormData) { await setStatus(form, "reviewed"); }
export async function dismiss(form: FormData) { await setStatus(form, "dismissed"); }
