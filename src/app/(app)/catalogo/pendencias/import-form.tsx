"use client";
import { useActionState } from "react";
import { buttonCls, ghostCls } from "@/components/ui";
import { applyImport, previewImport, type ImportState } from "../actions";

export function ImportForm() {
  const [state, preview, pending] = useActionState<ImportState, FormData>(previewImport, {});
  return (
    <>
      <form action={preview} className="flex flex-wrap gap-2">
        <input type="file" name="file" required accept=".csv,.xlsx,text/csv" aria-label="Planilha CSV ou XLSX" />
        <button className={ghostCls} disabled={pending}>{pending ? "Lendo…" : "Ver prévia"}</button>
      </form>
      {state.error && <p role="alert" className="mt-2 text-sm text-red-800">{state.error}</p>}
      {!!state.errors?.length && <ul className="mt-2 text-sm text-red-800">{state.errors.map((e) => <li key={e}>{e} Linha ignorada.</li>)}</ul>}
      {state.changes && !state.changes.length && <p className="mt-2 text-sm">Nada a alterar.</p>}
      {!!state.changes?.length && (
        <form action={applyImport} className="mt-3">
          <input type="hidden" name="rows" value={state.rows} />
          <ul className="mb-3 max-h-96 space-y-2 overflow-auto text-sm">
            {state.changes.map((c) => (
              <li key={c.productId}><strong>{c.code} {c.name}</strong>
                <ul className="ml-4">{c.diff.map((d) => <li key={d.label}>{d.label}: {d.from} → {d.to}</li>)}</ul>
              </li>
            ))}
          </ul>
          <button className={buttonCls}>Confirmar {state.changes.length} produto(s)</button>
        </form>
      )}
    </>
  );
}
