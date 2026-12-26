"use server";

import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { adminClient } from "@/lib/supabase/admin";
import { decide } from "@/modules/quality/preflight";

const PATH = "/configuracoes/qualidade";

export async function decideFinding(f: FormData) {
  const { workspace, user } = await requireContext(["owner"]);
  const decision = f.get("decision") === "released" ? "released" : "dismissed";
  if (!await decide(adminClient(), workspace.id, String(f.get("id") ?? ""), user.id, decision)) {
    fail(PATH, "Item já tratado, ou é uma regra crítica que não pode ser liberada.");
  }
  done(PATH, decision === "released"
    ? "Liberado para este texto. Envie de novo; supressão, permissão, limites e pausa continuam valendo."
    : "Marcado como retido em definitivo.");
}
