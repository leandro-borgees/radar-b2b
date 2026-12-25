"use client";

import { useActionState } from "react";
import { Badge, buttonCls, inputCls } from "@/components/ui";
import { simulate, type Simulation } from "./actions";

export function Simulator() {
  const [result, action, pending] = useActionState(simulate, {} as Simulation);
  return (
    <form action={action} className="space-y-2">
      <textarea name="text" required rows={3} maxLength={3000} aria-label="Mensagem de teste" placeholder="Escreva como se fosse o cliente" className={inputCls} />
      <button className={buttonCls} disabled={pending}>{pending ? "Analisando…" : "Simular"}</button>
      {result.error && <p className="text-sm text-red-800">{result.error}</p>}
      {result.reply && (
        <div className="space-y-2 rounded-md border border-dashed border-amber-400 bg-amber-50 p-3 text-sm">
          <Badge tone="warn">SIMULAÇÃO: nada foi gravado nem enviado</Badge>
          <p><strong>Identificado ({result.source === "ai" ? "IA" : "regras"}):</strong> {result.summary}</p>
          {result.handoff && <p><strong>Precisa de uma pessoa:</strong> {result.handoff}</p>}
          <p className="whitespace-pre-wrap"><strong>Resposta que seria sugerida:</strong>{"\n"}{result.reply}</p>
        </div>
      )}
    </form>
  );
}
