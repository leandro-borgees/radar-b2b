"use client";

import { useState } from "react";
import { buttonCls, inputCls } from "@/components/ui";

/** Abre o WhatsApp do operador com o rascunho; nada é enviado pelo sistema. */
export function WaDraft({ phone, initial }: { phone: string; initial: string }) {
  const [draft, setDraft] = useState(initial);
  return (
    <div className="space-y-2">
      <textarea aria-label="Rascunho" className={inputCls} rows={4} value={draft} onChange={(e) => setDraft(e.target.value)} />
      <a className={buttonCls} target="_blank" rel="noopener noreferrer" href={`https://wa.me/${phone}?text=${encodeURIComponent(draft)}`}>
        Abrir no WhatsApp
      </a>
    </div>
  );
}
