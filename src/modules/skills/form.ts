/** Editor estruturado <-> especificação. Listas: um item por linha. Campos: "nome | tipo | obrigatório | opções | oficial | registrar". */
import type { Field, Spec } from "./contract";
import { examplesFromForm } from "./examples-form";

const TYPES = { text: "texto", number: "número", boolean: "sim/não", list: "lista" } as const;

export const fieldsText = (l: Field[]) => l.map((f) =>
  [f.name, TYPES[f.type], f.required ? "obrigatório" : "opcional", f.options?.join(", ") ?? "", f.official ? "oficial" : "", f.retain ? "registrar" : ""]
    .join(" | ").replace(/[ |]+$/, "")).join("\n");

const lines = (v: string) => v.split("\n").map((x) => x.trim()).filter(Boolean);

export const parseFields = (v: string) => lines(v).map((l) => {
  const [name, type = "texto", required = "obrigatório", options, mark, keep] = l.split("|").map((x) => x.trim());
  const found = Object.entries(TYPES).find(([, label]) => label === type.toLowerCase());
  const choices = options?.split(",").map((x) => x.trim()).filter(Boolean);
  // Tipo ou obrigatoriedade escritos errado não viram um padrão silencioso: o contrato recusa.
  return { name, type: found?.[0] ?? type, required: required === "obrigatório" ? true : required === "opcional" ? false : required,
    ...(choices?.length ? { options: choices } : {}), ...(mark ? { official: mark === "oficial" ? true : mark } : {}), ...(keep ? { retain: keep === "registrar" ? true : keep } : {}) };
});

export const LISTS = { rules: "Regras comerciais", steps: "Etapas", validations: "Validações", exceptions: "Exceções", stopConditions: "Condições de parada" } as const;

export function specFromForm(form: FormData) {
  const text = (k: string) => String(form.get(k) ?? "").replace(/\r\n/g, "\n").trim();
  let examples: unknown;
  try { examples = form.has("exampleRows") ? examplesFromForm(form) : JSON.parse(text("examples") || "[]"); }
  catch { throw new Error("Os exemplos não estão em um formato válido (lista JSON)."); }
  return {
    name: text("name"), purpose: text("purpose"), domain: text("domain"), agent: text("agent"), instructions: text("instructions"),
    knowledge: text("knowledge"), ...Object.fromEntries(Object.keys(LISTS).map((k) => [k, lines(text(k))])),
    escalation: text("escalation"), slaMinutes: Number(text("slaMinutes")), maxTokens: Number(text("maxTokens")),
    autonomy: text("autonomy"), evidenceRequired: form.get("evidenceRequired") === "on",
    inputs: parseFields(text("inputs")), outputs: parseFields(text("outputs")),
    tools: form.getAll("tools").map(String), dependencies: lines(text("dependencies")), examples,
  };
}

/** Texto para comparar versões: uma seção por campo. */
export function specText(s: Spec) {
  return Object.entries(s).map(([k, v]) => `[${k}]\n${k === "inputs" || k === "outputs" ? fieldsText(v as Field[])
    : k === "examples" ? (v as Spec["examples"]).map((e) => JSON.stringify(e)).join("\n")
      : Array.isArray(v) ? v.join("\n") : String(v)}`).join("\n");
}
