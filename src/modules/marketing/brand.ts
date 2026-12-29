/** Perfil de marca por operação. Orienta a escrita; nunca serve de prova para afirmação (só o catálogo). */
import type { SupabaseClient } from "@supabase/supabase-js";
import { missingTable } from "@/modules/reports/sales";

export const UNAVAILABLE = "Aplique a migração 0040 para usar este recurso.";

export type Finding = { code: string; label: string; excerpt: string };

export type Brand = {
  logo_url: string | null; rights_note: string | null; colors: string[]; voice: string | null; audience: string | null;
  differentials: string | null; restrictions: string[]; channel_tones: Record<string, string>;
  /** Migração 0058. Ausente sem ela. */
  visual_references?: string | null;
};
export async function loadBrand(db: SupabaseClient, ws: string): Promise<{ available: boolean; brand: Brand | null }> {
  const { data, error } = await db.from("brand_profiles").select("*").eq("workspace_id", ws).maybeSingle();
  if (error) {
    if (missingTable(error)) return { available: false, brand: null };
    throw new Error(error.message);
  }
  return { available: true, brand: data as Brand | null };
}

const list = (v: string) => [...new Set(v.split(/[\n;,]/).map((s) => s.trim()).filter(Boolean))].slice(0, 30);

export type BrandInput = {
  logo_url: string; rights_note: string; colors: string; voice: string; audience: string;
  differentials: string; restrictions: string; channel_tones: string; visual_references?: string;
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
  const references = text(f.visual_references ?? "");
  // Sem a 0058 a coluna não existe: só é enviada quando há texto ou quando o perfil lido já a tem.
  const stored = (await loadBrand(db, ws)).brand;
  const { error } = await db.from("brand_profiles").upsert({
    ...(references || (stored && "visual_references" in stored) ? { visual_references: references } : {}),
    workspace_id: ws, logo_url: logo || null, rights_note: text(f.rights_note), colors, voice: text(f.voice),
    audience: text(f.audience), differentials: text(f.differentials), restrictions: list(f.restrictions),
    channel_tones: tones, updated_by: userId, updated_at: new Date().toISOString(),
  }, { onConflict: "workspace_id" });
  if (!error) return { ok: true as const };
  if (/visual_references/.test(error.message)) return { error: "Aplique a migração 0058 para salvar as referências." };
  return { error: missingTable(error) ? UNAVAILABLE : "Não foi possível salvar o perfil." };
}

export function brandGuidance(b: Brand | null, channel: string): string {
  if (!b) return "";
  const tone = b.channel_tones[channel.trim().toLowerCase()];
  const lines = [
    b.voice && `Linguagem: ${b.voice}`, tone && `Tom neste canal: ${tone}`, b.audience && `Audiência: ${b.audience}`,
    b.colors.length > 0 && `Cores da marca (para indicações visuais): ${b.colors.join(", ")}`,
    b.differentials && `Diferenciais (orientam o enfoque; só afirme o que o catálogo confirmar): ${b.differentials}`,
    b.visual_references && `Referências de estilo e estrutura (não copie texto, imagem nem marca de terceiros): ${b.visual_references}`,
    b.restrictions.length > 0 && `Nunca use: ${b.restrictions.join("; ")}`,
  ].filter(Boolean);
  return lines.length ? `\nPerfil da marca (estilo, não é fonte de fatos):\n${lines.join("\n")}` : "";
}

/** Trecho das peças visuais. As cores vão à parte das referências: só as referências passam pela conferência de afirmações. */
export const brandColors = (b: Brand | null) => (b?.colors.length ? `Paleta preferida da marca: ${b.colors.join(", ")}.` : "");
export const brandReferences = (b: Brand | null) =>
  (b?.visual_references ? `Referências de estilo (não reproduzir obras, marcas ou pessoas): ${b.visual_references.slice(0, 500)}` : "");

const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
export const restrictedTerms = (text: string, b: Brand | null): Finding[] => {
  const t = norm(text);
  // Palavra inteira: proibir "arte" não barra "parte".
  const word = (r: string) => new RegExp(`(?<![\\p{L}\\p{N}])${norm(r).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u");
  return (b?.restrictions ?? []).filter((r) => word(r).test(t))
    .map((r) => ({ code: "brand", label: "termo proibido pela marca", excerpt: r }));
};
