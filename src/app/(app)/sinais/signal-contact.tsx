"use client";
import { useState } from "react";
import { buttonCls, inputCls } from "@/components/ui";
import { saveSignalPhone } from "./actions";

/** Telefone, mensagem sugerida e botão de WhatsApp; nada é enviado pelo sistema. */
export function SignalContact(props: { signalId: string; phone: string | null; suggested: string }) {
  const [phone, setPhone] = useState(props.phone ?? "");
  const [draft, setDraft] = useState(props.suggested);
  return (
    <div className="mt-2 space-y-2 rounded-md border border-stone-200 p-2">
      <form action={saveSignalPhone} className="flex flex-wrap items-center gap-2">
        <input type="hidden" name="id" value={props.signalId} />
        <input className={inputCls + " !w-44"} name="phone" value={phone} onChange={(e) => setPhone(e.target.value)}
          placeholder="Telefone (WhatsApp)" aria-label="Telefone para contato" />
        <button className={buttonCls}>Salvar telefone</button>
      </form>
      <textarea aria-label="Mensagem sugerida" className={inputCls} rows={3} value={draft} onChange={(e) => setDraft(e.target.value)} />
      {phone ? (
        <a className={buttonCls} target="_blank" rel="noopener noreferrer"
          href={`https://wa.me/${phone.replace(/\D/g, "")}?text=${encodeURIComponent(draft)}`}>
          Entrar em contato (WhatsApp)
        </a>
      ) : <p className="text-sm text-stone-600">Salve um telefone para abrir o WhatsApp.</p>}
    </div>
  );
}
