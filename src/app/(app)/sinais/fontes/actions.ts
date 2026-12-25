"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { COMMERCIAL, type Role } from "@/lib/roles";
import { adminClient } from "@/lib/supabase/admin";
import { runSignalSource } from "@/modules/intel/collect";

const back = "/sinais/fontes";
const MANAGERS: Role[] = ["owner", "commercial_manager"];
const uuid = (v: unknown) => z.uuid().safeParse(v).data;
const link = z.string().trim().max(500).refine((v) => !v || /^https?:\/\/\S+$/i.test(v), "Use um link começando com http ou https.");
const text = (max: number) => z.string().trim().max(max);

const schema = z.object({
  kind: z.enum(["rss", "page", "pncp"], { error: "Escolha o tipo." }),
  name: z.string().trim().min(2, "Informe o nome.").max(120),
  url: link, terms_url: link,
  frequency_hours: z.coerce.number().int().min(1, "Frequência mínima de 1 hora.").max(720),
  companyName: text(200), city: text(80), selector: text(120),
});

export async function addSource(form: FormData) {
  const { supabase, workspace } = await requireContext(MANAGERS);
  const parsed = schema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return fail(back, parsed.error.issues[0]?.message ?? "Dados inválidos.");
  const { kind, name, url, terms_url, frequency_hours, companyName, city, selector } = parsed.data;
  if (kind !== "pncp" && !url) return fail(back, "Informe o endereço da fonte.");
  const config = Object.fromEntries(Object.entries({ companyName, city, selector }).filter(([, v]) => v));
  const { error } = await supabase.from("signal_sources").insert({
    workspace_id: workspace.id, kind, name, url: url || null, terms_url: terms_url || null, frequency_hours, config,
    collection_allowed: Boolean(form.get("collection_allowed")), enabled: Boolean(form.get("enabled")),
  });
  if (error) { console.error(error); return fail(back, "Não foi possível salvar a fonte."); }
  revalidatePath(back);
  done(back, "Fonte salva.");
}

export async function updateSource(form: FormData) {
  const { supabase, workspace } = await requireContext(MANAGERS);
  const id = uuid(form.get("id"));
  const hours = z.coerce.number().int().min(1).max(720).safeParse(form.get("frequency_hours")).data;
  if (!id || !hours) return fail(back, "Dados inválidos.");
  const enabled = Boolean(form.get("enabled"));
  const { data, error } = await supabase.from("signal_sources").update({
    collection_allowed: Boolean(form.get("collection_allowed")), enabled, frequency_hours: hours, next_run_at: null,
  }).eq("workspace_id", workspace.id).eq("id", id).select("id");
  if (error || !data.length) return fail(back, "Não foi possível alterar a fonte.");
  revalidatePath(back);
  done(back, "Fonte atualizada.");
}

export async function removeSource(form: FormData) {
  const { supabase, workspace } = await requireContext(MANAGERS);
  const id = uuid(form.get("id"));
  if (!id) return fail(back, "Fonte inválida.");
  const { data, error } = await supabase.from("signal_sources").delete().eq("workspace_id", workspace.id).eq("id", id).select("id");
  if (error || !data.length) return fail(back, "Não foi possível excluir a fonte.");
  revalidatePath(back);
  done(back, "Fonte excluída. Os sinais já coletados continuam.");
}

export async function collectNow(form: FormData) {
  const { workspace } = await requireContext(COMMERCIAL);
  const id = uuid(form.get("id"));
  if (!id) return fail(back, "Fonte inválida.");
  let result;
  try { result = await runSignalSource(adminClient(), workspace.id, id, { manual: true }); }
  catch (e) { console.error(e); }
  if (!result) return fail(back, "Não foi possível coletar.");
  revalidatePath(back);
  revalidatePath("/sinais");
  if (result.status === "ok") done(back, result.message);
  fail(back, result.message);
}

export async function setFairLead(form: FormData) {
  const { supabase, workspace } = await requireContext(["owner"]);
  const days = z.coerce.number().int().min(1).max(365).safeParse(form.get("fair_lead_days")).data;
  if (!days) return fail(back, "Informe um número de dias entre 1 e 365.");
  const { data, error } = await supabase.from("workspaces")
    .update({ commercial_rules: { ...workspace.commercial_rules, fair_lead_days: days } }).eq("id", workspace.id).select("id");
  if (error || !data.length) return fail(back, "Não foi possível salvar.");
  revalidatePath(back);
  done(back, "Antecedência salva. Os prazos são recalculados na próxima manutenção diária.");
}
