"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { toCents } from "@/lib/format";
import { COMMERCIAL, type Role } from "@/lib/roles";
import { OBSERVATION_KINDS } from "@/modules/intel/competitors";
import { isoDate } from "@/modules/radar/text";

const back = "/concorrencia";
const MANAGERS: Role[] = ["owner", "commercial_manager"];
const uuid = (v: unknown) => z.uuid().safeParse(v).data;
const link = z.string().trim().max(500).regex(/^https?:\/\/\S+$/i, "Use um link começando com http ou https.");

export async function addCompetitor(form: FormData) {
  const { supabase, workspace } = await requireContext(MANAGERS);
  const parsed = z.object({
    name: z.string().trim().min(2, "Informe o nome.").max(160),
    site_url: z.union([z.literal(""), link]), notes: z.string().trim().max(1000),
  }).safeParse(Object.fromEntries(form));
  if (!parsed.success) return fail(back, parsed.error.issues[0]?.message ?? "Dados inválidos.");
  const { name, site_url, notes } = parsed.data;
  const { error } = await supabase.from("competitors")
    .insert({ workspace_id: workspace.id, name, site_url: site_url || null, notes: notes || null });
  if (error) return fail(back, error.code === "23505" ? "Esse concorrente já está cadastrado." : "Não foi possível salvar.");
  revalidatePath(back);
  done(back, "Concorrente cadastrado.");
}

export async function toggleCompetitor(form: FormData) {
  const { supabase, workspace } = await requireContext(MANAGERS);
  const id = uuid(form.get("id"));
  if (!id) return fail(back, "Concorrente inválido.");
  const { data, error } = await supabase.from("competitors").update({ active: form.get("active") === "1" })
    .eq("workspace_id", workspace.id).eq("id", id).select("id");
  if (error || !data.length) return fail(back, "Não foi possível alterar.");
  revalidatePath(back);
  done(back, "Concorrente atualizado.");
}

export async function addObservation(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const parsed = z.object({
    competitor_id: z.uuid({ error: "Escolha o concorrente." }),
    kind: z.enum(OBSERVATION_KINDS, { error: "Escolha o tipo." }),
    title: z.string().trim().min(2, "Descreva o que viu.").max(300),
    price: z.string().trim().max(20), source_url: link, note: z.string().trim().max(1000), observed_on: z.string(),
  }).safeParse(Object.fromEntries(form));
  if (!parsed.success) return fail(back, parsed.error.issues[0]?.message ?? "Dados inválidos.");
  const v = parsed.data;
  // Preço só quando publicado: vazio continua nulo.
  const price = v.price ? toCents(v.price) : null;
  if (v.price && price === null) return fail(back, "Preço inválido.");
  const day = v.observed_on ? isoDate(v.observed_on) : null;
  if (v.observed_on && (!day || Date.parse(day) > Date.now())) return fail(back, "Data da observação inválida.");
  const { error } = await supabase.from("competitor_observations").insert({
    workspace_id: workspace.id, competitor_id: v.competitor_id, kind: v.kind, title: v.title, price_cents: price,
    source_url: v.source_url, note: v.note || null, ...(day ? { observed_at: `${day}T12:00:00Z` } : {}),
  });
  if (error) { console.error(error); return fail(back, "Não foi possível salvar a observação."); }
  revalidatePath(back);
  done(back, "Observação registrada.");
}

export async function removeObservation(form: FormData) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const id = uuid(form.get("id"));
  if (!id) return fail(back, "Observação inválida.");
  const { data, error } = await supabase.from("competitor_observations").delete().eq("workspace_id", workspace.id).eq("id", id).select("id");
  if (error || !data.length) return fail(back, "Não foi possível excluir.");
  revalidatePath(back);
  done(back, "Observação excluída.");
}
