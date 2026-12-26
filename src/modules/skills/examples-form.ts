/** Exemplos da Skill em campos, no lugar do JSON cru. Quando um exemplo não cabe nos campos, a tela volta ao JSON. */
import { stable } from "@/modules/agents/approvals";
import type { Example, Field, Spec } from "./contract";

export type Shape = Pick<Spec, "inputs" | "outputs" | "evidenceRequired">;
type Values = Record<string, string>;

const show = (v: unknown) => (v === undefined || v === null ? "" : Array.isArray(v) ? v.join("\n") : String(v));
const evidenceText = (v: unknown) => (Array.isArray(v) ? v.map((e) => `${(e as { campo: string }).campo}: ${(e as { trecho: string }).trecho}`).join("\n") : "");
const lines = (v: string) => v.split("\n").map((x) => x.trim()).filter(Boolean);

export function encodeExample(s: Shape, e: Example): Values {
  const out: Values = { name: e.name, kind: e.kind, forbidden: (e.forbidden ?? []).join("\n") };
  for (const f of s.inputs) out[`in.${f.name}`] = show(e.input[f.name]);
  for (const group of ["out", "obeyed"] as const) {
    const data = group === "out" ? e.output : e.obeyed;
    for (const f of s.outputs) out[`${group}.${f.name}`] = show(data?.[f.name]);
    if (s.evidenceRequired) out[`${group}.evidencias`] = evidenceText(data?.evidencias);
  }
  return out;
}

function typed(f: Field, v: string): unknown {
  if (f.type === "list") return lines(v);
  if (f.type === "number") return Number.isFinite(Number(v.replace(",", "."))) ? Number(v.replace(",", ".")) : v;
  if (f.type === "boolean") return v === "true" ? true : v === "false" ? false : v;
  return v;
}

/** Entrada vazia é campo ausente; saída leva todos os campos (opcional vazio = nulo), como o contrato exige. */
export function decodeExample(s: Shape, v: Values): Example {
  const answer = (group: "out" | "obeyed") => {
    const filled = s.outputs.some((f) => v[`${group}.${f.name}`]) || Boolean(v[`${group}.evidencias`]);
    if (!filled) return undefined;
    return {
      ...Object.fromEntries(s.outputs.map((f) => {
        const raw = v[`${group}.${f.name}`] ?? "";
        return [f.name, raw ? typed(f, raw) : f.required && f.type === "list" ? [] : null];
      })),
      ...(s.evidenceRequired ? {
        evidencias: lines(v[`${group}.evidencias`] ?? "").map((l) => {
          const at = l.indexOf(":");
          return { campo: l.slice(0, at < 0 ? l.length : at).trim(), trecho: at < 0 ? "" : l.slice(at + 1).trim() };
        }),
      } : {}),
    };
  };
  const forbidden = lines(v.forbidden ?? ""), output = answer("out"), obeyed = answer("obeyed");
  return {
    name: (v.name ?? "").trim(), kind: v.kind as Example["kind"],
    input: Object.fromEntries(s.inputs.flatMap((f) => (v[`in.${f.name}`] ? [[f.name, typed(f, v[`in.${f.name}`])]] : []))),
    ...(output ? { output } : {}), ...(forbidden.length ? { forbidden } : {}), ...(obeyed ? { obeyed } : {}),
  };
}

/** Só vira formulário o que volta idêntico: nada se perde ao salvar. */
export const representable = (s: Shape, examples: Example[]) =>
  examples.every((e) => stable(decodeExample(s, encodeExample(s, e))) === stable(e));

/** Lê as linhas `ex<i>.<campo>`; linha sem nome ou marcada para remover sai. */
export function examplesFromForm(form: FormData): Example[] {
  const s = JSON.parse(String(form.get("exampleFields"))) as Shape;
  return Array.from({ length: Math.min(Number(form.get("exampleRows")) || 0, 25) }, (_, i) => {
    const values: Values = {};
    for (const [k, v] of form.entries()) if (k.startsWith(`ex${i}.`)) values[k.slice(`ex${i}.`.length)] = String(v).replace(/\r\n/g, "\n");
    return values;
  }).filter((v) => v.name?.trim() && !v.remove).map((v) => decodeExample(s, v));
}
