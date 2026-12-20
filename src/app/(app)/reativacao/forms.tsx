"use client";
import { useActionState, useState } from "react";
import { buttonCls, ghostCls, inputCls } from "@/components/ui";
import { TASKS } from "@/modules/ai/tasks";
import { runAssistant, saveDraft, type AssistState } from "./actions";

const Status = ({ s }: { s: AssistState }) => (
  <p role="status" className="text-xs text-stone-600">
    {s.source === "ai" ? "Sugestão gerada por IA: revise antes de usar. " : ""}{s.notice}
  </p>
);

export function Assistant() {
  const [state, action, busy] = useActionState(runAssistant, {} as AssistState);
  const [input, setInput] = useState("");
  return (
    <form action={action} className="space-y-3">
      <label className="block text-sm">Tarefa
        <select name="task" className={inputCls}>{Object.entries(TASKS).map(([k, t]) => <option key={k} value={k}>{t.label}</option>)}</select>
      </label>
      <label className="block text-sm">Texto da fonte ou conversa
        <textarea name="input" rows={8} maxLength={8000} required className={inputCls} value={input} onChange={(e) => setInput(e.target.value)} />
      </label>
      <button className={buttonCls} disabled={busy}>{busy ? "Processando…" : "Gerar"}</button>
      <Status s={state} />
      {state.text && <pre className="whitespace-pre-wrap rounded-md bg-stone-100 p-3 text-sm">{state.text}</pre>}
    </form>
  );
}

export function DraftEditor({ companyId, initial, context }: { companyId: string; initial: string; context: string }) {
  const [body, setBody] = useState(initial);
  const [state, suggest, busy] = useActionState(async (prev: AssistState, form: FormData) => {
    const next = await runAssistant(prev, form);
    if (next.text && next.source === "ai") setBody(next.text);
    return next;
  }, {} as AssistState);
  return (
    <div className="space-y-2">
      <form action={saveDraft} className="space-y-2">
        <input type="hidden" name="company" value={companyId} />
        <textarea name="body" aria-label="Rascunho" rows={5} maxLength={2000} className={inputCls} value={body} onChange={(e) => setBody(e.target.value)} />
        <button className={buttonCls}>Salvar rascunho</button>
      </form>
      <form action={suggest}>
        <input type="hidden" name="task" value="draft" />
        <input type="hidden" name="input" value={context} />
        <button className={ghostCls} disabled={busy}>{busy ? "Gerando…" : "Sugerir com IA"}</button>
      </form>
      <Status s={state} />
    </div>
  );
}
