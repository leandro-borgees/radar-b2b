"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireContext } from "@/lib/auth";
import { appUrl } from "@/lib/env";
import { done, fail } from "@/lib/flash";
import type { Role } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import { contentReview } from "@/modules/quality/reviewer";
import { redirect } from "next/navigation";
import { edit, generate, markTest, publish, revoke, UNAVAILABLE } from "@/modules/materials/service";
import { TYPES, type MaterialType } from "@/modules/materials/templates";
import { missingTable } from "@/modules/seasonal/service";

const MANAGERS: Role[] = ["owner", "commercial_manager"];
const PATH = "/marketing/materiais";
const id = (form: FormData, key = "id") => z.uuid().parse(form.get(key));

async function act(run: (c: Awaited<ReturnType<typeof requireContext>>) => Promise<string>) {
  const context = await requireContext(MANAGERS);
  let message = "", error: string | null = null;
  try { message = await run(context); }
  catch (e) {
    console.error(e);
    error = e instanceof Error && missingTable(e) ? UNAVAILABLE : e instanceof Error ? e.message : "Não foi possível concluir.";
  }
  if (error) return fail(PATH, error);
  revalidatePath(PATH);
  done(PATH, message);
}

export async function create(form: FormData) {
  await act(async ({ workspace, user }) => {
    const type = z.enum(Object.keys(TYPES) as [MaterialType, ...MaterialType[]]).parse(form.get("type"));
    const field = (k: string) => String(form.get(k) ?? "");
    await generate(adminClient(), workspace.id, type, {
      userId: user.id, siteBase: appUrl(), segment: field("segment"), objective: field("objective"), focus: field("focus"),
    });
    return "Rascunho gerado. Revise o PDF antes de publicar.";
  });
}

export async function approve(form: FormData) {
  await act(async ({ workspace, user }) => {
    const on = (k: string) => form.get(k) === "on";
    const { note } = await publish(adminClient(), workspace.id, id(form), user.id,
      { facts: on("facts"), brand: on("brand"), rights: on("rights") }, new Date(), contentReview(workspace.id));
    return `Publicado. A página de captura já está no ar. ${note}`;
  });
}

export async function withdraw(form: FormData) {
  await act(async ({ workspace }) => {
    await revoke(adminClient(), workspace.id, id(form));
    return "Material revogado: a página e os links deixaram de funcionar.";
  });
}

export async function test(form: FormData) {
  await act(async ({ workspace }) => {
    await markTest(adminClient(), workspace.id, id(form), form.get("test") === "1");
    return "Registro atualizado.";
  });
}

/** Os campos das seções vêm como s0_heading, s0_text, s0_items (um por linha). Seção sem título sai. */
export async function save(form: FormData) {
  const { workspace, user } = await requireContext(MANAGERS);
  const source = id(form);
  const field = (k: string) => String(form.get(k) ?? "").trim();
  const lines = (k: string) => field(k).split("\n").map((l) => l.trim()).filter(Boolean);
  const sections = [];
  for (let i = 0; form.has(`s${i}_heading`); i++) {
    if (field(`s${i}_heading`)) sections.push({ heading: field(`s${i}_heading`), text: field(`s${i}_text`), items: lines(`s${i}_items`) });
  }
  let next = "", error = "";
  try {
    next = await edit(adminClient(), workspace.id, source, { title: field("title"), intro: field("intro"), sections, notes: lines("notes") }, user.id);
  } catch (e) {
    console.error(e);
    error = e instanceof Error ? e.message : "Não foi possível salvar.";
  }
  if (error) fail(`${PATH}/${source}/editar`, error);
  revalidatePath(PATH);
  redirect(`${PATH}?ok=${encodeURIComponent(next ? "Nova versão em rascunho. Revise o PDF antes de publicar." : "")}`);
}
