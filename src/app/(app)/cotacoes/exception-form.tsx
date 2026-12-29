"use client";
import { useActionState, useState } from "react";
import { ghostCls, inputCls } from "@/components/ui";

type State = { calculation?: string; justification?: string; source?: "ai" | "rules"; error?: string };

/** Aprovar continua sendo um ato da gestão: a sugestão só preenche o campo, que pode ser editado. */
export function ExceptionForm(props: {
  approve: (form: FormData) => Promise<void>; suggest: (state: State, form: FormData) => Promise<State>;
  hidden: Record<string, string>;
}) {
  const [state, suggest, pending] = useActionState(props.suggest, {});
  const [text, setText] = useState("");
  const [applied, setApplied] = useState<State>(state);
  if (applied !== state) {
    setApplied(state);
    // A frase padrão não é motivo: só o texto da IA preenche o campo.
    if (state.source === "ai" && state.justification && !text) setText(state.justification);
  }
  const fields = Object.entries(props.hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />);
  return (
    <div className="space-y-2">
      <form action={props.approve} className="flex flex-wrap gap-2">
        {fields}
        <input className={`${inputCls} max-w-xs`} name="justification" required minLength={10} maxLength={500} value={text}
          onChange={(e) => setText(e.target.value)} placeholder="Justificativa da exceção" aria-label="Justificativa da exceção" />
        <button className={ghostCls}>Aprovar exceção (margem ou prazo)</button>
      </form>
      <form action={suggest}>
        {fields}
        <button className={ghostCls} disabled={pending}>Sugerir justificativa</button>
      </form>
      {state.error && <p role="alert" className="text-sm text-red-800">{state.error}</p>}
      {state.calculation && (
        <p className="text-sm" role="status">{state.calculation} {state.source === "ai" ? "Texto sugerido por IA: confira antes de aprovar." : "Sem sugestão de IA."}</p>
      )}
    </div>
  );
}
