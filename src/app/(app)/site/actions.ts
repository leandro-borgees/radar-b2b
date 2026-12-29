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
import { privacyUrl } from "@/modules/site/data";
import { parseCustomFields, toSlug } from "@/modules/site/form";
import { missingTable } from "@/modules/reports/sales";
import { normalizeHost, txtMatches, txtName } from "@/modules/site/hosts";
import { PAGE_TEMPLATES } from "@/modules/site/templates";
import {
  approveVersion as approve, contentOf, FORM_FIELDS, listBlocks, listVersions, NEEDS_0046, publish, renamePage, saveDraft, startExperiment, stopExperiment, unpublishTo, type Content,
} from "@/modules/site/landing";

const EDITORS = ["owner", "commercial_manager", "media"] as const;

export async function saveBrand(form: FormData) {
  const { supabase, workspace } = await requireContext(["owner"]);
  const rawPhone = text(form, "whatsapp");
  const whatsapp = rawPhone ? phoneE164(rawPhone) : "";
  if (whatsapp === null) fail("/site", "WhatsApp inválido.");
  const color = text(form, "color");
  if (!/^#[0-9a-f]{6}$/i.test(color)) fail("/site", "Cor inválida.");
  const policy = text(form, "privacy_url");
  if (policy && !privacyUrl(policy)) fail("/site", "A política de privacidade precisa ser um endereço https.");
  const brand: Record<string, string> = {
    ...workspace.brand, privacy_url: policy, name: text(form, "name"), tagline: text(form, "tagline"), intro: text(form, "intro"), color, whatsapp: whatsapp!,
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
    // Parte do último rascunho: fotos e blocos entram por ações próprias.
    const base = (await listVersions(supabase, workspace.id, id))?.[0]?.content ?? contentOf(page!);
    // Caixas desmarcadas não chegam no formulário: a lista vem sempre inteira daqui.
    const config = Object.fromEntries(Object.keys(FORM_FIELDS).map((k) => [k, fields[`form_${k}`] ?? base.form[k as keyof typeof FORM_FIELDS]]));
    draft = await saveDraft(supabase, workspace.id, page!, {
      ...base, ...fields,
      product_ids: form.has("products_shown") ? form.getAll("product_ids") : base.product_ids,
      compare_kit_ids: form.has("compare_shown") ? form.getAll("compare_kit_ids") : base.compare_kit_ids,
      testimonial_ids: form.has("testimonials_shown") ? form.getAll("testimonial_ids") : base.testimonial_ids,
      form: { ...config, custom: "custom_fields" in fields ? parseCustomFields(fields.custom_fields) : base.form.custom },
    });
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

export async function approveVersion(form: FormData) {
  const { supabase, workspace, user } = await requireContext(["owner", "commercial_manager"]);
  const id = text(form, "id");
  await onPage(`/site/paginas/${id}`, "Versão aprovada. Agora ela pode ser publicada.",
    () => approve(supabase, workspace.id, id, text(form, "version"), user.id));
}

export async function publishVersion(form: FormData) {
  const { supabase, workspace } = await requireContext(EDITORS);
  const id = text(form, "id");
  await onPage(`/site/paginas/${id}`, "Versão publicada.", () => publish(supabase, workspace.id, id, text(form, "version")));
}

export async function unpublishPage(form: FormData) {
  const { supabase, workspace } = await requireContext(EDITORS);
  const id = text(form, "id");
  await onPage(`/site/paginas/${id}`, "Página despublicada.", () => unpublishTo(supabase, workspace.id, id, text(form, "redirect_to")));
}

export async function changeAddress(form: FormData) {
  const { supabase, workspace } = await requireContext(EDITORS);
  const id = text(form, "id");
  await onPage(`/site/paginas/${id}`, "Endereço alterado. O antigo leva ao novo.", () => renamePage(supabase, workspace.id, id, toSlug(text(form, "slug"))));
}

/** Muda o último rascunho (cria uma versão). O que está no ar só muda ao publicar. */
async function editDraft(form: FormData, ok: string, change: (c: Content, context: Awaited<ReturnType<typeof requireContext>>) => Promise<Content>) {
  const context = await requireContext(EDITORS);
  const { supabase, workspace } = context;
  const id = text(form, "id");
  await onPage(`/site/paginas/${id}`, ok, async () => {
    const { data: page } = await supabase.from("landing_pages").select("*").eq("workspace_id", workspace.id).eq("id", id).maybeSingle();
    if (!page) throw new Error("Página não encontrada.");
    const versions = await listVersions(supabase, workspace.id, id);
    if (!versions) throw new Error("Aplique a migração 0038 para usar fotos e blocos.");
    await saveDraft(supabase, workspace.id, page, await change(versions[0]?.content ?? contentOf(page), context));
  });
}

export async function addPagePhoto(form: FormData) {
  await editDraft(form, "Foto adicionada ao rascunho.", async (content, { workspace }) => {
    const file = form.get("photo"), alt = text(form, "alt");
    if (!(file instanceof File) || !file.size) throw new Error("Escolha uma foto.");
    if (alt.length < 3) throw new Error("Descreva a foto (texto alternativo).");
    if (content.photos.length >= 8) throw new Error("No máximo 8 fotos.");
    if (form.get("rights") !== "on") throw new Error("Confirme que a foto é real e que há direito de uso.");
    const upload = await readUpload(file, 4 * MB, IMAGE_MIMES);
    if ("error" in upload) throw new Error(upload.error);
    const path = storagePath(workspace.id, "landing", text(form, "id"), upload.mime);
    // O papel e a página já foram conferidos; a política do bucket não inclui mídia.
    const { error } = await adminClient().storage.from("catalog").upload(path, upload.bytes, { contentType: upload.mime });
    if (error) throw new Error(error.message);
    return { ...content, photos: [...content.photos, { path, alt }] };
  });
}

/** O arquivo fica: versões anteriores ainda podem usá-lo. */
export async function removePagePhoto(form: FormData) {
  await editDraft(form, "Foto removida do rascunho.", async (content) =>
    ({ ...content, photos: content.photos.filter((p) => p.path !== text(form, "path")) }));
}

export async function addPageBlock(form: FormData) {
  await editDraft(form, "Bloco adicionado ao rascunho.", async (content, { supabase, workspace }) => {
    const saved = text(form, "block");
    let block = { heading: text(form, "heading"), body: text(form, "block_body") };
    if (saved) {
      const found = (await listBlocks(supabase, workspace.id))?.find((b) => b.id === saved);
      if (!found) throw new Error("Bloco não encontrado.");
      block = { heading: found.heading, body: found.body };
    }
    if (!block.heading) throw new Error("O bloco precisa de um título.");
    const name = text(form, "name");
    if (!saved && name) {
      const { error } = await supabase.from("landing_blocks")
        .upsert({ workspace_id: workspace.id, name: name.slice(0, 80), ...block }, { onConflict: "workspace_id,name" });
      if (error) throw new Error(missingTable(error) ? NEEDS_0046 : error.message);
    }
    return { ...content, blocks: [...content.blocks, block] };
  });
}

export async function removePageBlock(form: FormData) {
  await editDraft(form, "Bloco removido do rascunho.", async (content) =>
    ({ ...content, blocks: content.blocks.filter((_, i) => String(i) !== text(form, "index")) }));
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
