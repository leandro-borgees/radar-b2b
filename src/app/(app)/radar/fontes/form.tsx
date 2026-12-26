import { buttonCls, Field, inputCls } from "@/components/ui";
import { saveSource } from "../actions";

export type Source = {
  id?: string; name?: string; kind?: string; url?: string | null; terms_url?: string | null; collection_allowed?: boolean;
  segment?: string | null; region?: string | null; frequency_hours?: number; config?: Record<string, unknown>;
};
export const KIND_LABEL: Record<string, string> = { feed: "Feed (RSS, iCal, JSON)", api: "API (JSON)", public_list: "Lista pública (HTML)", manual: "Registro manual", import: "Importação de arquivo" };

const EXAMPLE = `Lista HTML: {"event":{"name":"Feira X","startsOn":"2027-03-10"},"selectors":{"item":".expositor","name":"h3","booth":".estande","link":"a"}}
API: {"records":"events","itemsPath":"data","fields":{"name":"titulo","startsOn":"inicio"}}`;

export function SourceForm({ source = {} }: { source?: Source }) {
  const { next_step, ...config } = (source.config ?? {}) as { next_step?: string };
  return (
    <form action={saveSource} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {source.id && <input type="hidden" name="id" value={source.id} />}
      <Field label="Nome"><input className={inputCls} name="name" defaultValue={source.name} required /></Field>
      <Field label="Tipo">
        <select className={inputCls} name="kind" defaultValue={source.kind ?? "manual"}>
          {Object.entries(KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </Field>
      <Field label="URL"><input className={inputCls} type="url" name="url" defaultValue={source.url ?? ""} /></Field>
      <Field label="Link dos termos conferidos"><input className={inputCls} type="url" name="terms_url" defaultValue={source.terms_url ?? ""} /></Field>
      <Field label="Segmento"><input className={inputCls} name="segment" defaultValue={source.segment ?? ""} /></Field>
      <Field label="Região"><input className={inputCls} name="region" defaultValue={source.region ?? ""} /></Field>
      <Field label="Frequência em horas (a agenda roda no máximo 1 vez por dia)"><input className={inputCls} type="number" min={1} name="frequency_hours" defaultValue={source.frequency_hours ?? 24} /></Field>
      <Field label="Próximo passo"><input className={inputCls} name="next_step" defaultValue={next_step ?? ""} /></Field>
      <div className="sm:col-span-2">
        <Field label="Configuração (JSON)">
          <textarea className={inputCls + " font-mono"} rows={5} name="config" defaultValue={JSON.stringify(config, null, 2)} />
        </Field>
        <pre className="mt-1 whitespace-pre-wrap break-all text-xs text-stone-600">{EXAMPLE}</pre>
      </div>
      <label className="flex gap-2 text-sm sm:col-span-2">
        <input type="checkbox" name="collection_allowed" defaultChecked={source.collection_allowed} />
        Conferi os termos e há permissão para coleta automática
      </label>
      <button className={buttonCls}>Salvar fonte</button>
    </form>
  );
}
