"use client";
import { useActionState } from "react";
import { buttonCls, ghostCls, inputCls } from "@/components/ui";
import { MAP_KEYS } from "@/modules/kits/enrich";
import { applyImport, previewImport, type ImportState } from "../actions";

export function ImportForm({ driveItem }: { driveItem?: string }) {
  const [state, preview, pending] = useActionState<ImportState, FormData>(previewImport, {});
  return (
    <>
      <form action={preview} className="flex flex-wrap gap-2">
        {driveItem ? <input type="hidden" name="drive_item" value={driveItem} />
          : <input type="file" name="file" required accept=".csv,.xlsx,text/csv" aria-label="Planilha CSV ou XLSX" />}
        <button className={ghostCls} disabled={pending}>{pending ? "Lendo…" : driveItem ? "Ver prévia da planilha do Drive" : "Ver prévia"}</button>
      </form>
      {state.error && <p role="alert" className="mt-2 text-sm text-red-800">{state.error}</p>}
      {!!state.head?.length && (
        <details className="mt-3" open={Boolean(state.error)}>
          <summary className="cursor-pointer text-sm underline">Mapear colunas</summary>
          <form action={preview} key={state.source} className="mt-2 grid gap-2 sm:grid-cols-2">
            <input type="hidden" name="source" value={state.source} />
            <input type="hidden" name="file_name" value={state.fileName} />
            {state.head.map((h, i) => (
              <label key={i} className="text-sm">{h || `Coluna ${i + 1}`}
                <select className={inputCls} name={`map_${i}`} defaultValue={state.mapping?.[i] ?? ""}>
                  <option value="">Ignorar</option>
                  {MAP_KEYS.map((k) => <option key={k} value={k}>{k}</option>)}
                </select>
              </label>
            ))}
            <button className={ghostCls} disabled={pending}>Atualizar prévia</button>
          </form>
        </details>
      )}
      {!!state.errors?.length && <ul className="mt-2 text-sm text-red-800">{state.errors.map((e) => <li key={e}>{e} Linha ignorada.</li>)}</ul>}
      {state.changes && !state.changes.length && <p className="mt-2 text-sm">Nada a alterar.</p>}
      {!!state.changes?.length && (
        <form action={applyImport} className="mt-3">
          <input type="hidden" name="rows" value={state.rows} />
          <input type="hidden" name="file_name" value={state.fileName} />
          <ul className="mb-3 max-h-96 space-y-2 overflow-auto text-sm">
            {state.changes.map((c) => (
              <li key={c.productId}><strong>{c.code} {c.name}</strong>
                <ul className="ml-4">{c.diff.map((d) => <li key={d.label}>{d.label}: {d.from} → {d.to}</li>)}</ul>
                {!!c.floor?.below.length && <p className="ml-4 font-medium text-red-800">Abaixo do piso de margem. {c.floor.below.join("; ")}</p>}
                {c.floor?.unknown && <p className="ml-4 text-amber-900">Custo não informado: piso de margem não conferido.</p>}
              </li>
            ))}
          </ul>
          {state.prices && <label className="mb-2 flex gap-2 text-sm"><input type="checkbox" name="policy_ok" required />
            Conferi os novos preços e custos com a política comercial (margem mínima e condições).</label>}
          {state.changes.some((c) => c.floor?.below.length) && (state.owner
            ? <label className="mb-2 flex gap-2 text-sm"><input type="checkbox" name="floor_ok" required />
              Autorizo gravar os preços marcados como abaixo do piso de margem.</label>
            : <p role="alert" className="mb-2 text-sm text-red-800">Há linhas abaixo do piso de margem: somente o proprietário autoriza. Corrija a planilha e gere a prévia de novo.</p>)}
          <button className={buttonCls} disabled={!state.owner && state.changes.some((c) => c.floor?.below.length)}>Confirmar {state.changes.length} produto(s)</button>
        </form>
      )}
    </>
  );
}
