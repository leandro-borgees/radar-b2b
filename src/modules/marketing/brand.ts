/** Perfil de marca por operação. Orienta a escrita; nunca serve de prova para afirmação (só o catálogo). */
import type { SupabaseClient } from "@supabase/supabase-js";
import { missingTable } from "@/modules/seasonal/due";
import type { Finding } from "@/modules/studio/rules";

export const UNAVAILABLE = "Aplique a migração 0040 para usar este recurso.";

export type Brand = {
  logo_url: string | null; rights_note: string | null; colors: string[]; voice: string | null; audience: string | null;
  differentials: string | null; restrictions: string[]; channel_tones: Record<string, string>;
};
const COLS = "logo_url,rights_note,colors,voice,audience,differentials,restrictions,channel_tones";

export async function loadBrand(db: SupabaseClient, ws: string): Promise<{ available: boolean; brand: Brand | null }> {
  const { data, error } = await db.from("brand_profiles").select(COLS).eq("workspace_id", ws).maybeSingle();
  if (error) {
    if (missingTable(error)) return { available: false, brand: null };
    throw new Error(error.message);
  }
  return { available: true, brand: data as Brand | null };
}

const list = (v: string) => [...new Set(v.split(/[\n;,]/).map((s) => s.trim()).filter(Boolean))].slice(0, 30);

export type BrandInput = {
  logo_url: string; rights_note: string; colors: string; voice: string; audience: string;
  differentials: string; restrictions: string; channel_tones: string;
};
export async function saveBrand(db: SupabaseClient, ws: string, userId: string, f: BrandInput) {
  const logo = f.logo_url.trim();
  if (logo && !/^https:\/\/\S+$/i.test(logo)) return { error: "O endereço do logo precisa começar com https://." };
  if (logo && !f.rights_note.trim()) return { error: "Informe de onde vem o direito de usar o logo." };
  const colors = list(f.colors);
  if (colors.some((c) => !/^#[0-9a-f]{6}$/i.test(c))) return { error: "Use cores no formato #RRGGBB." };
  // Uma linha por canal: "instagram: descontraído".
  const tones = Object.fromEntries(f.channel_tones.split("\n").map((l) => l.split(":"))
    .filter((p) => p.length > 1 && p[0].trim()).map(([k, ...v]) => [k.trim().toLowerCase(), v.join(":").trim().slice(0, 300)]));
  const text = (v: string) => v.trim().slice(0, 1000) || null;
  const { error } = await db.from("brand_profiles").upsert({
    workspace_id: ws, logo_url: logo || null, rights_note: text(f.rights_note), colors, voice: text(f.voice),
    audience: text(f.audience), differentials: text(f.differentials), restrictions: list(f.restrictions),
    channel_tones: tones, updated_by: userId, updated_at: new Date().toISOString(),
  }, { onConflict: "workspace_id" });
  return error ? { error: missingTable(error) ? UNAVAILABLE : "Não foi possível salvar o perfil." } : { ok: true as const };
}

export function brandGuidance(b: Brand | null, channel: string): string {
  if (!b) return "";
  const tone = b.channel_tones[channel.trim().toLowerCase()];
  const lines = [
    b.voice && `Linguagem: ${b.voice}`, tone && `Tom neste canal: ${tone}`, b.audience && `Audiência: ${b.audience}`,
    b.restrictions.length > 0 && `Nunca use: ${b.restrictions.join("; ")}`,
  ].filter(Boolean);
  return lines.length ? `\nPerfil da marca (estilo, não é fonte de fatos):\n${lines.join("\n")}` : "";
}

const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
export const restrictedTerms = (text: string, b: Brand | null): Finding[] => {
  const t = norm(text);
  // Palavra inteira: proibir "arte" não barra "parte".
  const word = (r: string) => new RegExp(`(?<![\\p{L}\\p{N}])${norm(r).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u");
  return (b?.restrictions ?? []).filter((r) => word(r).test(t))
    .map((r) => ({ code: "brand", label: "termo proibido pela marca", excerpt: r }));
};
