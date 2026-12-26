"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import type { Role } from "@/lib/roles";
import { appUrl } from "@/lib/env";
import { adminClient } from "@/lib/supabase/admin";
import { confirmRemoved, linkCampaign, pauseLinkedAds, prepareDrafts, withdrawalText } from "@/modules/seasonal/links";
import { assignStep, approvePlan, cancelPlan, createLandingDraft, createPlan, loadPlans, missingTable, setStepDone, UNAVAILABLE } from "@/modules/seasonal/service";

const MANAGERS: Role[] = ["owner", "commercial_manager"];
const PATH = "/calendario/campanhas";
const id = (form: FormData, key: string) => z.uuid().parse(form.get(key));
type Context = Awaited<ReturnType<typeof requireContext>>;

async function drafts({ workspace, user }: Context, planId: string) {
  const plan = (await loadPlans(adminClient(), workspace.id)).find((p) => p.id === planId);
  if (plan?.status !== "approved") throw new Error("Aprove a campanha antes de preparar os rascunhos.");
  return (await prepareDrafts(adminClient(), workspace.id, plan, { userId: user.id, siteBase: appUrl() })).join(" ");
}

/** Só o proprietário autoriza pausa de anúncio. */
const pauser = ({ supabase, workspace, user, role }: Context) =>
  role === "owner" ? { owner: supabase, userId: user.id, timeZone: workspace.timezone } : undefined;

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
  await act(MANAGERS, async (context) => {
    const { workspace, user } = context;
    const planId = id(form, "plan");
    const n = await approvePlan(adminClient(), workspace.id, planId, user.id, workspace.timezone, new Date(),
      { prospects: form.get("prospects") === "1" });
    return `Campanha aprovada. ${n} alerta(s) de contato criado(s); nada foi enviado. ${await drafts(context, planId)}`;
  });
}

export async function cancel(form: FormData) {
  await act(MANAGERS, async (context) => {
    const report = await cancelPlan(adminClient(), context.workspace.id, id(form, "plan"), "Cancelada pela gestão", pauser(context));
    return `Campanha cancelada. ${withdrawalText(report)}`;
  });
}

export async function prepare(form: FormData) {
  await act(MANAGERS, async (context) => (await drafts(context, id(form, "plan"))) || "Os rascunhos já estavam preparados.");
}

export async function pauseAds(form: FormData) {
  await act(["owner"], async (context) => {
    const ads = await pauseLinkedAds(adminClient(), context.workspace.id, id(form, "plan"), pauser(context));
    if (!ads.length) return "Nenhum anúncio enviado à plataforma está ligado a esta campanha.";
    return ads.map((a) => `${a.name}: ${a.detail}`).join(" ");
  });
}

export async function linkAd(form: FormData) {
  await act(MANAGERS, async ({ workspace, user }) => {
    await linkCampaign(adminClient(), workspace.id, id(form, "plan"), id(form, "campaign"), user.id);
    return "Anúncio ligado à campanha.";
  });
}

export async function removed(form: FormData) {
  await act(MANAGERS, async ({ workspace, user }) => {
    await confirmRemoved(adminClient(), workspace.id, id(form, "link"), user.id);
    return "Retirada registrada.";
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

export async function owner(form: FormData) {
  await act(MANAGERS, async ({ workspace }) => {
    await assignStep(adminClient(), workspace.id, id(form, "step"), String(form.get("owner") ?? "") || null);
    return "Responsável atualizado.";
  });
}
