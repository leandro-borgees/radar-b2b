/**
 * O que fica gravado de uma execução de Skill (vendas também lê, e a linha não muda). Por padrão nenhum dado
 * privado: opções declaradas e sim/não ficam; o resto vira só a forma. O texto só é guardado, mascarado e
 * cortado, no campo marcado como "registrar".
 */
import { mask } from "@/modules/ai/mask";
import { shape } from "./active";
import type { Field } from "./contract";

const CLIP = 500;
const clip = (v: string) => mask(v).slice(0, CLIP);

export function sanitize(fields: Field[], value: unknown, sources: string[] = []) {
  if (!value || typeof value !== "object") return null;
  const data = value as Record<string, unknown>;
  const out: Record<string, unknown> = Object.fromEntries(fields.flatMap((f) => {
    const v = data[f.name];
    if (v === undefined || v === null) return [];
    if (typeof v === "boolean") return [[f.name, v]];
    if (typeof v === "string" && f.options?.includes(v)) return [[f.name, v]];
    if (!f.retain) return [[f.name, shape(v)]];
    return [[f.name, Array.isArray(v) ? v.slice(0, 20).map((x) => clip(String(x))) : clip(String(v))]];
  }));
  // Da evidência fica só de onde veio, nunca o trecho.
  if (Array.isArray(data.evidencias)) {
    // O nome vem da IA (inclusive em resposta recusada): só passa o que é uma origem conhecida.
    const known = new Set([...sources, ...fields.map((f) => f.name), "conhecimento"]);
    out.evidencias = data.evidencias.map((e) => {
      const campo = String((e as { campo?: unknown }).campo ?? "");
      return known.has(campo) ? campo : "outro";
    });
  }
  return out;
}
