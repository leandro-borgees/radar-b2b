"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireContext } from "@/lib/auth";
import { done, fail } from "@/lib/flash";
import { adminClient } from "@/lib/supabase/admin";
import type { Role } from "@/lib/roles";
import { isoDate } from "@/modules/radar/text";
import { BASE_YEAR, CATEGORIES } from "@/modules/intel/calendar";
import { copyYear, importBase } from "@/modules/intel/calendar-service";
import { cancelEventPlans, fillComputedDates, syncPlans } from "@/modules/seasonal/service";

const MANAGERS: Role[] = ["owner", "commercial_manager"];
const uuid = (v: unknown) => z.uuid().safeParse(v).data;
const year = z.coerce.number().int().min(2024).max(2100);
const back = (y: unknown) => `/calendario?ano=${year.safeParse(y).data ?? BASE_YEAR}`;
const text = (max: number) => z.string().trim().max(max);

const schema = z.object({
  name: z.string().trim().min(2, "Informe o nome.").max(160),
  year, month: z.coerce.number().int().min(1).max(12),
  starts_on: text(10), ends_on: text(10),
  category: z.enum(CATEGORIES),
  segment: text(80), city: text(80),
  source_name: z.string().trim().min(1, "Informe a fonte.").max(120),
  source_url: text(500).refine((v) => !v || /^https?:\/\/\S+$/i.test(v), "Use um link começando com http ou https."),
  lead_days: z.coerce.number().int().min(0).max(365),
});

export async function saveEvent(form: FormData) {
  const { supabase, workspace } = await requireContext(MANAGERS);
  const path = back(form.get("year"));
  const parsed = schema.safeParse(Object.fromEntries(form));
  if (!parsed.success) return fail(path, parsed.error.issues[0]?.message ?? "Dados inválidos.");
  const v = parsed.data;
  const starts = isoDate(v.starts_on), ends = isoDate(v.ends_on);
  if ((v.starts_on && !starts) || (v.ends_on && !ends)) return fail(path, "Data inválida.");
  if (starts && (Number(starts.slice(0, 4)) !== v.year || Number(starts.slice(5, 7)) !== v.month))
    return fail(path, "A data de início precisa ser do mês e ano informados.");
  if (ends && (!starts || ends < starts)) return fail(path, "O fim precisa ser igual ou posterior ao início.");
  const confirmed = Boolean(form.get("confirmed"));
  if (confirmed && (!starts || (!v.source_url && !v.source_name.startsWith("Regra de cálculo:")))) return fail(path, "Para confirmar, informe a data de início e o link onde ela foi conferida.");
  const row = {
    name: v.name, year: v.year, month: v.month, starts_on: starts, ends_on: ends, category: v.category,
    segment: v.segment || null, city: v.city || null, source_name: v.source_name, source_url: v.source_url || null,
    lead_days: v.lead_days, date_status: confirmed ? "confirmed" : "estimated", verified_at: confirmed ? new Date().toISOString() : null,
  };
  const id = uuid(form.get("id"));
  const r = id
    ? await supabase.from("calendar_events").update({ ...row, active: Boolean(form.get("active")) })
      .eq("workspace_id", workspace.id).eq("id", id).select("id")
    : await supabase.from("calendar_events").insert({ ...row, workspace_id: workspace.id }).select("id");
  if (r.error?.code === "23505") return fail(path, "Já existe um evento com esse nome nesse ano.");
  if (r.error || !r.data.length) { console.error(r.error); return fail(path, "Não foi possível salvar."); }
  // Adiamento ou desativação chega aos planos já; o job repete se falhar aqui.
  if (id) await syncPlans(adminClient(), workspace.id).catch((e) => console.error("campanhas sazonais", e));
  revalidatePath("/calendario");
  done(path, "Evento salvo.");
}

export async function removeEvent(form: FormData) {
  const { supabase, workspace } = await requireContext(MANAGERS);
  const path = back(form.get("year"));
  const id = uuid(form.get("id"));
  if (!id) return fail(path, "Evento inválido.");
  const owned = await supabase.from("calendar_events").select("id").eq("workspace_id", workspace.id).eq("id", id);
  if (owned.error || !owned.data.length) return fail(path, "Não foi possível excluir.");
  let unpaused = 0;
  try { unpaused = await cancelEventPlans(adminClient(), workspace.id, id); }
  catch (e) { console.error(e); return fail(path, "Não foi possível cancelar a campanha desta data. Tente de novo."); }
  const { data, error } = await supabase.from("calendar_events").delete().eq("workspace_id", workspace.id).eq("id", id).select("id");
  if (error || !data.length) return fail(path, "Não foi possível excluir.");
  revalidatePath("/calendario");
  done(path, unpaused ? `Evento excluído. ATENÇÃO: ${unpaused} anúncio(s) sem pausa confirmada; veja Campanhas sazonais.` : "Evento excluído.");
}

export async function importCalendar() {
  const { supabase, workspace } = await requireContext(MANAGERS);
  let added: number | null = null;
  try { added = await importBase(supabase, workspace.id, workspace.commercial_rules); }
  catch (e) { console.error(e); }
  if (added === null) return fail(back(BASE_YEAR), "Não foi possível importar o calendário.");
  revalidatePath("/calendario");
  done(back(BASE_YEAR), added ? `${added} data(s) importada(s).` : "O calendário-base já estava importado.");
}

export async function copyToNextYear(form: FormData) {
  const { supabase, workspace } = await requireContext(MANAGERS);
  const from = year.max(2099).safeParse(form.get("year")).data;
  if (!from) return fail("/calendario", "Ano inválido.");
  let added: number | null = null;
  try { added = await copyYear(supabase, workspace.id, from); }
  catch (e) { console.error(e); }
  if (added === null) return fail(back(from), "Não foi possível copiar.");
  revalidatePath("/calendario");
  done(back(from + 1), `${added} data(s) copiada(s) como estimativa. Confira cada uma na fonte.`);
}

export async function computeDates(form: FormData) {
  const { supabase, workspace } = await requireContext(MANAGERS);
  const y = year.safeParse(form.get("year")).data;
  if (!y) return fail("/calendario", "Ano inválido.");
  let changed: number | null = null;
  try { changed = await fillComputedDates(supabase, workspace.id, y); }
  catch (e) { console.error(e); }
  if (changed === null) return fail(back(y), "Não foi possível calcular as datas.");
  revalidatePath("/calendario");
  done(back(y), changed ? `${changed} data(s) calculada(s) por regra.` : "Nenhuma data sem dia tem regra de cálculo.");
}
