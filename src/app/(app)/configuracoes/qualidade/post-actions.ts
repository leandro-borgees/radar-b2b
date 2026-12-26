"use server";

import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { adminClient } from "@/lib/supabase/admin";
import { audit } from "@/modules/crm/server";
import { reviewPostCheck, runPostChecks } from "@/modules/quality/post-execution";

const PATH = "/configuracoes/qualidade";

export async function checkExecutions() {
  const { workspace } = await requireContext(["owner", "commercial_manager"]);
  const created = await runPostChecks(adminClient(), workspace.id);
  if (created === null) fail(PATH, "Aplique a migração 0063 para conferir as execuções.");
  done(PATH, created ? `${created} achado(s) novo(s).` : "Nada novo encontrado.");
}

export async function decidePostCheck(form: FormData) {
  const { workspace, user } = await requireContext(["owner", "commercial_manager"]);
  const id = String(form.get("id") ?? "");
  const status = form.get("status") === "false_positive" ? "false_positive" : "resolved";
  if (!await reviewPostCheck(adminClient(), workspace.id, id, user.id, status)) fail(PATH, "Achado não encontrado.");
  await audit({ workspace, user }, "post_check_reviewed", "post_checks", id, { status });
  done(PATH, "Achado revisado.");
}
