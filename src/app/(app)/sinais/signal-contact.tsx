"use client";
import { useState } from "react";
import { buttonCls, inputCls } from "@/components/ui";
import { saveSignalPhone } from "./actions";

/** Telefone, mensagem sugerida e botão de WhatsApp; nada é enviado pelo sistema. */
export function SignalContact(props: { signalId: string; phone: string | null; suggested: string }) {
  // `phoneInput` é só o que está sendo digitado no campo; o link do WhatsApp nunca usa esse valor.
  const [phoneInput, setPhoneInput] = useState(props.phone ?? "");
  // `savedPhone` é o telefone já validado (phoneE164) e persistido pelo servidor — só ele habilita o link.
  const [savedPhone, setSavedPhone] = useState(props.phone);
  const [draft, setDraft] = useState(props.suggested);
  // `revalidatePath` na action refaz esta prop com o valor normalizado; sincroniza o estado salvo durante a renderização quando ela mudar (sem efeito).
  const [prevPhone, setPrevPhone] = useState(props.phone);
  if (prevPhone !== props.phone) {
    setPrevPhone(props.phone);
    setSavedPhone(props.phone);
    setPhoneInput(props.phone ?? "");
  }
  return (
    <div className="mt-2 space-y-2 rounded-md border border-line p-2">
      <form action={saveSignalPhone} className="flex flex-wrap items-center gap-2">
        <input type="hidden" name="id" value={props.signalId} />
        <input className={inputCls + " !w-44"} name="phone" value={phoneInput} onChange={(e) => setPhoneInput(e.target.value)}
          placeholder="Telefone (WhatsApp)" aria-label="Telefone para contato" />
        <button className={buttonCls}>Salvar telefone</button>
      </form>
      <textarea aria-label="Mensagem sugerida" className={inputCls} rows={3} value={draft} onChange={(e) => setDraft(e.target.value)} />
      {savedPhone ? (
        <a className={buttonCls} target="_blank" rel="noopener noreferrer"
          href={`https://wa.me/${savedPhone}?text=${encodeURIComponent(draft)}`}>
          Entrar em contato (WhatsApp)
        </a>
      ) : <p className="text-sm text-muted">Salve um telefone para abrir o WhatsApp.</p>}
    </div>
  );
}
