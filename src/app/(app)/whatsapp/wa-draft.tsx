"use client";

import { useState } from "react";
import { buttonCls, inputCls } from "@/components/ui";

/** Abre o WhatsApp do operador com o rascunho; nada é enviado pelo sistema. */
export function WaDraft(props: { initial: string } & ({ phone: string; blocked?: null } | { phone?: null; blocked: string })) {
  const [draft, setDraft] = useState(props.initial);
  // Bloqueado: o telefone nem chega ao navegador.
  if (!props.phone) return <p className="text-sm text-red-800">{props.blocked}</p>;
  const phone = props.phone;
  return (
    <div className="space-y-2">
      <textarea aria-label="Rascunho" className={inputCls} rows={4} value={draft} onChange={(e) => setDraft(e.target.value)} />
      <a className={buttonCls} target="_blank" rel="noopener noreferrer" href={`https://wa.me/${phone}?text=${encodeURIComponent(draft)}`}>
        Abrir no WhatsApp
      </a>
    </div>
  );
}
