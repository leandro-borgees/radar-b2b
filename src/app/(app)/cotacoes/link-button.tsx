"use client";
import { useActionState } from "react";
import { buttonCls, inputCls } from "@/components/ui";

type State = { url?: string; error?: string };

export function LinkButton({ action, hidden, label }: { action: (state: State, form: FormData) => Promise<State>; hidden: Record<string, string>; label: string }) {
  const [state, submit, pending] = useActionState(action, {});
  return (
    <form action={submit} className="space-y-2">
      {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <button className={buttonCls} disabled={pending}>{label}</button>
      {state.error && <p role="alert" className="text-sm text-red-800">{state.error}</p>}
      {state.url && (
        <label className="block text-sm">Copie agora; o link não será mostrado de novo.
          <input className={inputCls} readOnly value={state.url} onFocus={(e) => e.target.select()} />
        </label>
      )}
    </form>
  );
}
