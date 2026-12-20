import Link from "next/link";
import { Field, ghostCls, inputCls } from "@/components/ui";

export const LIST_LABEL: Record<string, string> = { unknown: "Lista não verificada", not_published: "Lista ainda não publicada", published: "Lista publicada" };

export const Tabs = () => (
  <nav aria-label="Radar" className="mb-4 flex flex-wrap gap-2">
    {[["/radar", "Eventos"], ["/radar/fontes", "Fontes"], ["/radar/pesquisa", "Pesquisa manual"], ["/radar/importar", "Importar"], ["/radar/revisoes", "Revisões"]]
      .map(([href, label]) => <Link key={href} href={href} className={ghostCls}>{label}</Link>)}
  </nav>
);

export function EventPicker({ events }: { events: { id: string; name: string; edition: string }[] }) {
  return (
    <fieldset className="space-y-3 rounded-md border border-stone-200 p-3">
      <legend className="px-1 text-sm font-medium">Evento</legend>
      <Field label="Evento já cadastrado">
        <select name="event_id" className={inputCls} defaultValue="">
          <option value="">Cadastrar novo abaixo</option>
          {events.map((e) => <option key={e.id} value={e.id}>{e.name} ({e.edition})</option>)}
        </select>
      </Field>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Nome do novo evento"><input className={inputCls} name="event_name" /></Field>
        <Field label="Início"><input className={inputCls} type="date" name="event_starts_on" /></Field>
        <Field label="Cidade"><input className={inputCls} name="event_city" /></Field>
      </div>
    </fieldset>
  );
}
