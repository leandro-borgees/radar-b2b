"use server";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { audit } from "@/modules/crm/server";
import { entrySchema, TIME_ACTION, VOID_ACTION } from "@/modules/reports/time";

const PATH = "/resultados/tempo";

export async function logTime(form: FormData) {
  const ctx = await requireContext(["owner", "commercial_manager"]);
  const v = entrySchema.safeParse(Object.fromEntries(form));
  if (!v.success) fail(PATH, "Confira data, atividade, minutos e método.");
  await audit(ctx, TIME_ACTION, TIME_ACTION, null, v.data!);
  done(PATH, "Tempo registrado.");
}

/** O registro não é apagado: entra um estorno. */
export async function voidTime(form: FormData) {
  const ctx = await requireContext(["owner", "commercial_manager"]);
  const id = String(form.get("id"));
  if (!/^\d+$/.test(id)) fail(PATH, "Registro inválido.");
  await audit(ctx, VOID_ACTION, TIME_ACTION, id);
  done(PATH, "Registro estornado.");
}
