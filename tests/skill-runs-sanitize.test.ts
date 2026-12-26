/** R38-01: registro sem dado privado e exemplos em campos. */
import { describe, expect, it } from "vitest";
import { CATALOG } from "@/modules/skills/catalog";
import { parseSpec, type Field } from "@/modules/skills/contract";
import { decodeExample, encodeExample, representable } from "@/modules/skills/examples-form";
import { fieldsText, parseFields } from "@/modules/skills/form";
import { sanitize } from "@/modules/skills/sanitize";

const fields: Field[] = [
  { name: "mensagem", type: "text", required: true },
  { name: "canal", type: "text", required: true, options: ["email", "telefone"] },
  { name: "nota", type: "text", required: false, retain: true },
  { name: "ok", type: "boolean", required: true },
];

describe("registro da execução", () => {
  it("guarda só a forma, salvo o campo marcado (mascarado)", () => {
    const out = sanitize(fields, {
      mensagem: "Sou a Ana, ana@x.invalid", canal: "email", nota: "ligar para ana@x.invalid", ok: true, extra: "segredo",
      evidencias: [{ campo: "mensagem", trecho: "Sou a Ana" }],
    });
    const text = JSON.stringify(out);
    expect(text).not.toMatch(/Ana|ana@x|segredo/);
    expect(out).toMatchObject({ canal: "email", ok: true, mensagem: expect.stringMatching(/^texto/), evidencias: ["mensagem"] });
    expect(String(out!.nota)).toContain("ligar para");
  });

  it("a marca sobrevive à edição", () => {
    expect(parseFields(fieldsText(fields))).toEqual(fields);
  });

  it("os exemplos do catálogo voltam idênticos dos campos, ou a tela usa o JSON", () => {
    const fit = CATALOG.filter((c) => representable(parseSpec(c.spec), parseSpec(c.spec).examples));
    expect(fit.length).toBeGreaterThan(CATALOG.length / 2);
    const spec = parseSpec(fit[0].spec);
    for (const e of spec.examples) expect(decodeExample(spec, encodeExample(spec, e))).toEqual(e);
  });
});
