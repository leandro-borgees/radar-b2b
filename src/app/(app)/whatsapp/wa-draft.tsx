"use client";

import { useState } from "react";
import { buttonCls, inputCls } from "@/components/ui";
import { checkDraftLink } from "./draft-actions";

/** Abre o WhatsApp do operador com o rascunho; nada é enviado pelo sistema. */
export function WaDraft(props: { initial: string; target: { conversationId?: string; opportunityId?: string } } & ({ phone: string; blocked?: null } | { phone?: null; blocked: string })) {
  const [draft, setDraft] = useState(props.initial);
  const [checked, setChecked] = useState<{ text: string; reason: string | null }>();
  // Bloqueado: o telefone nem chega ao navegador.
  if (!props.phone) return <p className="text-sm text-red-800">{props.blocked}</p>;
  const phone = props.phone;
  // Rascunho com link de proposta: o botão do WhatsApp só aparece depois de conferido este texto.
  const needsCheck = /\/p\/[A-Za-z0-9_-]{32}/.test(draft);
  const released = !needsCheck || (checked?.text === draft && !checked.reason);
  return (
    <div className="space-y-2">
      <textarea aria-label="Rascunho" className={inputCls} rows={4} value={draft} onChange={(e) => setDraft(e.target.value)} />
      {released ? (
        <a className={buttonCls} target="_blank" rel="noopener noreferrer" href={`https://wa.me/${phone}?text=${encodeURIComponent(draft)}`}>
          Abrir no WhatsApp
        </a>
      ) : (
        <button type="button" className={buttonCls} onClick={async () => setChecked({ text: draft, reason: await checkDraftLink(props.target, draft) })}>
          Conferir link da proposta
        </button>
      )}
      {checked?.text === draft && checked.reason && <p role="alert" className="text-sm text-red-800">{checked.reason}</p>}
    </div>
  );
}
