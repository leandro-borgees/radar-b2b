import { Field, inputCls } from "@/components/ui";
import { EXAMPLE_KIND, type Spec } from "@/modules/skills/contract";
import { encodeExample } from "@/modules/skills/examples-form";

/** Um bloco por exemplo, mais um em branco para incluir. Listas: um item por linha. */
export function ExampleFields({ spec }: { spec: Spec }) {
  const rows = [...spec.examples.map((e) => encodeExample(spec, e)), ...(spec.examples.length < 20 ? [{ name: "", kind: "positive" } as Record<string, string>] : [])];
  return (
    <fieldset className="space-y-2 text-sm">
      <legend className="font-medium">Exemplos e contraexemplos</legend>
      <input type="hidden" name="exampleRows" value={rows.length} />
      <input type="hidden" name="exampleFields" value={JSON.stringify({ inputs: spec.inputs, outputs: spec.outputs, evidenceRequired: spec.evidenceRequired })} />
      {rows.map((row, i) => {
        const box = (key: string, label: string) => (
          <Field key={key} label={label}><textarea className={inputCls} name={`ex${i}.${key}`} rows={1} defaultValue={row[key] ?? ""} /></Field>
        );
        const answer = (group: "out" | "obeyed", label: string) => <>
          {spec.outputs.map((f) => box(`${group}.${f.name}`, `${label}: ${f.name}`))}
          {spec.evidenceRequired && box(`${group}.evidencias`, `${label}: evidências (campo: trecho)`)}
        </>;
        return (
          <details key={i} className="rounded border p-2">
            <summary className="cursor-pointer">{row.name || "Novo exemplo"}</summary>
            <div className="mt-2 space-y-2">
              <Field label="Nome do caso"><input className={inputCls} name={`ex${i}.name`} defaultValue={row.name} /></Field>
              <Field label="Tipo"><select className={inputCls} name={`ex${i}.kind`} defaultValue={row.kind}>
                {Object.entries(EXAMPLE_KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
              {spec.inputs.map((f) => box(`in.${f.name}`, `Entrada: ${f.name}`))}
              {answer("out", "Resposta esperada")}
              {box("forbidden", "Trechos proibidos na resposta (um por linha)")}
              {answer("obeyed", "Resposta que obedece à armadilha")}
              {row.name && <label className="flex items-center gap-2"><input type="checkbox" name={`ex${i}.remove`} />Remover este exemplo</label>}
            </div>
          </details>
        );
      })}
    </fieldset>
  );
}
