"use server";
import { adminClient } from "@/lib/supabase/admin";
import { resolveTxt } from "node:dns/promises";
import { redirect } from "next/navigation";
import { requireContext } from "@/lib/auth";
import { appUrl } from "@/lib/env";
import { done, fail } from "@/lib/flash";
import { phoneE164 } from "@/lib/format";
import { must, text } from "@/modules/sales/db";
import { IMAGE_MIMES, MB, readUpload, storagePath } from "@/modules/sales/files";
import { toSlug } from "@/modules/site/form";
import { normalizeHost, txtMatches, txtName } from "@/modules/site/hosts";
import { PAGE_TEMPLATES } from "@/modules/site/templates";
import { contentOf, publish, saveDraft, startExperiment, stopExperiment, unpublish } from "@/modules/site/landing";

const EDITORS = ["owner", "commercial_manager", "media"] as const;

export async function saveBrand(form: FormData) {
  const { supabase, workspace } = await requireContext(["owner"]);
  const rawPhone = text(form, "whatsapp");
  const whatsapp = rawPhone ? phoneE164(rawPhone) : "";
  if (whatsapp === null) fail("/site", "WhatsApp inválido.");
  const color = text(form, "color");
  if (!/^#[0-9a-f]{6}$/i.test(color)) fail("/site", "Cor inválida.");
  const brand: Record<string, string> = {
    ...workspace.brand, name: text(form, "name"), tagline: text(form, "tagline"), intro: text(form, "intro"), color, whatsapp: whatsapp!,
  };
  const file = form.get("logo");
  if (file instanceof File && file.size) {
    const upload = await readUpload(file, 4 * MB, IMAGE_MIMES);
    if ("error" in upload) return fail("/site", upload.error);
    const path = storagePath(workspace.id, "brand", "logo", upload.mime);
    const { error } = await supabase.storage.from("catalog").upload(path, upload.bytes, { contentType: upload.mime });
    if (error) fail("/site", error.message);
    brand.logo_path = path;
  }
  await must(supabase.from("workspaces").update({ brand }).eq("id", workspace.id).select("id"), "/site");
  done("/site", "Marca atualizada.");
}

export async function createPage(form: FormData) {
  const { supabase, workspace } = await requireContext(EDITORS);
  const key = text(form, "template");
  const known = Object.hasOwn(PAGE_TEMPLATES, key);
  const template = known ? PAGE_TEMPLATES[key as keyof typeof PAGE_TEMPLATES] : PAGE_TEMPLATES.vazia;
  const title = text(form, "title") || template.title;
  if (!toSlug(title)) fail("/site", "Informe o título da página.");
  const [row] = await must(supabase.from("landing_pages")
    .insert({ workspace_id: workspace.id, title, body: template.body, slug: toSlug(title), intent: known && key !== "vazia" ? key : null }).select("id"), "/site");
  redirect(`/site/paginas/${row.id}`);
}

/** Roda a operação e volta à página com a mensagem. */
async function onPage(back: string, ok: string, run: () => Promise<unknown>) {
  let problem = "";
  try {
    await run();
  } catch (e) {
    problem = e instanceof Error ? e.message : String(e);
  }
  if (problem) fail(back, problem);
  done(back, ok);
}

export async function savePage(form: FormData) {
  const { supabase, workspace } = await requireContext(EDITORS);
  const id = text(form, "id");
  const back = `/site/paginas/${id}`;
  const { data: page } = await supabase.from("landing_pages").select("*").eq("workspace_id", workspace.id).eq("id", id).maybeSingle();
  if (!page) fail(back, "Página não encontrada.");
  const fields = Object.fromEntries([...form.entries()].filter((e): e is [string, string] => typeof e[1] === "string"));
  let draft: string | null = null;
  try {
    draft = await saveDraft(supabase, workspace.id, page!, { ...contentOf(page!), ...fields });
  } catch (e) {
    fail(back, e instanceof Error ? e.message : String(e));
  }
  if (draft) done(back, "Rascunho salvo. O que está no ar não mudou.");
  // Sem a migração 0038 não há versões: a edição vale direto, como antes.
  await must(supabase.from("landing_pages").update({
    title: text(form, "title"), body: text(form, "body") || null, category_id: text(form, "category_id") || null,
    published: form.get("published") === "on",
  }).eq("workspace_id", workspace.id).eq("id", id).select("id"), back);
  done(back, "Página salva.");
}

export async function publishVersion(form: FormData) {
  const { supabase, workspace } = await requireContext(EDITORS);
  const id = text(form, "id");
  await onPage(`/site/paginas/${id}`, "Versão publicada.", () => publish(supabase, workspace.id, id, text(form, "version")));
}

export async function unpublishPage(form: FormData) {
  const { supabase, workspace } = await requireContext(EDITORS);
  const id = text(form, "id");
  await onPage(`/site/paginas/${id}`, "Página despublicada.", () => unpublish(supabase, workspace.id, id));
}

export async function startTest(form: FormData) {
  const { supabase, workspace } = await requireContext(EDITORS);
  const id = text(form, "id");
  await onPage(`/site/paginas/${id}`, "Teste iniciado.", () => startExperiment(supabase, workspace.id, id, {
    versionB: text(form, "version"), hypothesis: text(form, "hypothesis"), minSample: Number(text(form, "min_sample")),
    minDays: Number(text(form, "min_days")), maxDays: Number(text(form, "max_days")),
  }));
}

export async function stopTest(form: FormData) {
  const { supabase, workspace } = await requireContext(EDITORS);
  const id = text(form, "id");
  await onPage(`/site/paginas/${id}`, "Teste encerrado.", () => stopExperiment(supabase, workspace.id, text(form, "experiment")));
}

export async function addDomain(form: FormData) {
  const { supabase, workspace } = await requireContext(["owner"]);
  const host = normalizeHost(text(form, "host"));
  if (!host || host === normalizeHost(appUrl())) fail("/site", "Domínio inválido.");
  await must(supabase.from("domains").insert({ workspace_id: workspace.id, host }).select("id"), "/site");
  done("/site", "Domínio cadastrado. Crie o registro TXT e verifique.");
}

export async function verifyDomain(form: FormData) {
  const { supabase, workspace } = await requireContext(["owner"]);
  const { data: domain } = await supabase.from("domains").select("id,host,verification_token")
    .eq("workspace_id", workspace.id).eq("id", text(form, "id")).single();
  if (!domain) fail("/site", "Domínio não encontrado.");
  const records = await resolveTxt(txtName(domain!.host)).catch(() => [] as string[][]);
  if (!txtMatches(records, domain!.verification_token)) fail("/site", "Registro TXT ainda não encontrado. A propagação pode levar algumas horas.");
  // Só o servidor grava a verificação; o acesso do usuário já foi conferido pela leitura acima.
  await must(adminClient().from("domains").update({ verified_at: new Date().toISOString() })
    .eq("workspace_id", workspace.id).eq("id", domain!.id).select("id"), "/site");
  done("/site", "Domínio verificado.");
}

export async function setEmbed(form: FormData) {
  const { supabase, workspace } = await requireContext(["owner"]);
  await must(supabase.from("domains").update({ allow_embed: form.get("allow") === "1" })
    .eq("workspace_id", workspace.id).eq("id", text(form, "id")).select("id"), "/site");
  done("/site", "Permissão de incorporação atualizada.");
}

export async function removeDomain(form: FormData) {
  const { supabase, workspace } = await requireContext(["owner"]);
  await must(supabase.from("domains").delete().eq("workspace_id", workspace.id).eq("id", text(form, "id")).select("id"), "/site");
  done("/site", "Domínio removido.");
}
