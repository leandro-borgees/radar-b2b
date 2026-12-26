"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import type { Role } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import { approvePlan, cancelPlan, createLandingDraft, createPlan, missingTable, setStepDone, UNAVAILABLE } from "@/modules/seasonal/service";

const MANAGERS: Role[] = ["owner", "commercial_manager"];
const PATH = "/calendario/campanhas";
const id = (form: FormData, key: string) => z.uuid().parse(form.get(key));

/** Roda a ação com o papel conferido; a mensagem de negócio volta para a tela. */
async function act(roles: Role[], run: (c: Awaited<ReturnType<typeof requireContext>>) => Promise<string>) {
  const context = await requireContext(roles);
  let message: string, error: string | null = null;
  try { message = await run(context); }
  catch (e) {
    console.error(e);
    error = e instanceof Error && missingTable(e) ? UNAVAILABLE : e instanceof Error ? e.message : "Não foi possível concluir.";
    message = "";
  }
  if (error) return fail(PATH, error);
  revalidatePath(PATH);
  done(PATH, message);
}

export async function planEvent(form: FormData) {
  await act(MANAGERS, async ({ workspace, user }) => {
    const r = await createPlan(adminClient(), workspace.id, id(form, "event"), {
      userId: user.id, timezone: workspace.timezone,
      categoryId: z.uuid().safeParse(form.get("category")).data ?? null,
      budgetCents: Number(form.get("budget")) > 0 ? Math.round(Number(form.get("budget")) * 100) : null,
    });
    return r.created ? "Campanha planejada com passos e prazos." : "Essa data já tem campanha planejada.";
  });
}

export async function approve(form: FormData) {
  await act(MANAGERS, async ({ workspace, user }) => {
    const n = await approvePlan(adminClient(), workspace.id, id(form, "plan"), user.id, workspace.timezone);
    return `Campanha aprovada. ${n} alerta(s) de contato criado(s); nada foi enviado.`;
  });
}

export async function cancel(form: FormData) {
  await act(MANAGERS, async ({ workspace }) => {
    await cancelPlan(adminClient(), workspace.id, id(form, "plan"), "Cancelada pela gestão");
    return "Campanha cancelada: alertas abertos descartados e página fora do ar.";
  });
}

export async function landing(form: FormData) {
  await act(MANAGERS, async ({ workspace }) => {
    const slug = await createLandingDraft(adminClient(), workspace.id, id(form, "plan"));
    return `Página "${slug}" criada em rascunho. Revise e publique em Site.`;
  });
}

export async function step(form: FormData) {
  await act(["owner", "commercial_manager", "sales"], async ({ workspace, user }) => {
    await setStepDone(adminClient(), workspace.id, id(form, "step"), user.id, form.get("done") === "1");
    return "Passo atualizado.";
  });
}
