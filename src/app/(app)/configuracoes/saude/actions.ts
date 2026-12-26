"use server";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { uuid } from "@/modules/crm/schemas";
import { ALERT_KIND } from "@/modules/health/service";

const PATH = "/configuracoes/saude";

export async function resolveAlert(form: FormData) {
  const { supabase, workspace } = await requireContext(["owner", "commercial_manager"]);
  const { error } = await supabase.from("tasks").update({ done_at: new Date().toISOString() })
    .eq("workspace_id", workspace.id).eq("kind", ALERT_KIND).eq("id", uuid.parse(form.get("id")));
  if (error) fail(PATH, "Não foi possível marcar o alerta.");
  done(PATH, "Alerta marcado como visto.");
}
