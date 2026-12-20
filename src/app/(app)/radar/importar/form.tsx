"use client";
import { useActionState } from "react";
import { buttonCls, Field, ghostCls, inputCls, Table } from "@/components/ui";
import { confirmImport, previewImport, type Preview } from "../actions";
import { EventPicker } from "../parts";

export function ImportForm({ events }: { events: { id: string; name: string; edition: string }[] }) {
  const [state, preview, pending] = useActionState<Preview, FormData>(previewImport, {});
  return (
    <div className="space-y-4">
      <form action={preview} className="space-y-3">
        <Field label="Arquivo CSV (colunas: Empresa, CNPJ, Site, Estande, Papel, Link)">
          <input className={inputCls} type="file" name="file" accept=".csv,.txt,.xlsx" required />
        </Field>
        <button className={ghostCls} disabled={pending}>{pending ? "Lendo..." : "Ver prévia"}</button>
      </form>
      {state.error && <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-900">{state.error}</p>}
      {state.errors?.map((e) => <p key={e} className="text-sm text-amber-900">{e}</p>)}
      {state.items && state.items.length > 0 && (
        <form action={confirmImport} className="space-y-3">
          <p className="text-sm">{state.items.length} linha(s). Mostrando até 20.</p>
          <Table head={["Empresa", "Estande", "Site", "Link"]}>
            {state.items.slice(0, 20).map((x, i) => <tr key={i}><td>{x.company}</td><td>{x.booth}</td><td>{x.domain}</td><td className="break-all">{x.evidenceUrl}</td></tr>)}
          </Table>
          <input type="hidden" name="items" value={JSON.stringify(state.items)} />
          <EventPicker events={events} />
          <Field label="Link de evidência para linhas sem link"><input className={inputCls} type="url" name="evidence_url" /></Field>
          <label className="flex gap-2 text-sm"><input type="checkbox" name="official_list" /> Este arquivo é a lista oficial de expositores do evento</label>
          <button className={buttonCls}>Confirmar importação</button>
        </form>
      )}
    </div>
  );
}
