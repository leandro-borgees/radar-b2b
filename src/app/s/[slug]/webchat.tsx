"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { PrivacyNotice } from "./privacy-notice";
import { readTracking } from "./tracking";

type Msg = { from: "visitor" | "assistant" | "person"; text: string; at: string };
type State = { token: string; messages: Msg[]; handoff: boolean; needsContact: boolean; identified: boolean };
const WHO = { visitor: "Você", assistant: "Assistente automático", person: "Equipe" };
const field = "w-full border border-stone-400 bg-white px-2 py-2 text-base";

/** Chat discreto no canto: só abre quando o visitante pede. */
export function Webchat({ slug, name, privacyUrl }: { slug: string; name: string; privacyUrl?: string }) {
  const store = `radar-webchat:${slug}`;
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<State | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const button = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  // Reaproveitado quando o envio falha: repetir não duplica a mensagem.
  const pending = useRef<{ text: string; id: string } | null>(null);

  const call = useCallback(async (body: Record<string, unknown>) => {
    const res = await fetch("/api/public/webchat", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slug, ...body }),
    });
    const data = await res.json();
    if (!res.ok) {
      if (res.status === 401 || res.status === 410) {
        sessionStorage.removeItem(store);
        setState(null);
      }
      throw new Error(data.error ?? "Falha no envio.");
    }
    sessionStorage.setItem(store, data.token);
    setState(data);
  }, [slug, store]);

  useEffect(() => {
    if (!open) return;
    input.current?.focus();
    const refresh = () => {
      const token = sessionStorage.getItem(store);
      if (token) call({ action: "history", token }).catch((e: Error) => setError(e.message));
    };
    refresh();
    const timer = setInterval(refresh, 10_000);
    return () => clearInterval(timer);
  }, [open, call, store]);
  useEffect(() => { end.current?.scrollIntoView({ block: "nearest" }); }, [state?.messages.length]);

  const run = async (body: Record<string, unknown>, after?: () => void) => {
    setBusy(true);
    setError("");
    try {
      await call({ ...body, token: sessionStorage.getItem(store) ?? undefined });
      after?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const send = (e: React.FormEvent) => {
    e.preventDefault();
    const value = text.trim();
    if (!value || busy) return;
    if (pending.current?.text !== value) pending.current = { text: value, id: crypto.randomUUID() };
    void run({ action: "send", text: value, messageId: pending.current.id, tracking: readTracking(), page: window.location.pathname }, () => {
      pending.current = null;
      setText("");
    });
  };
  const identify = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void run({ action: "identify", ...Object.fromEntries(new FormData(e.currentTarget)) });
  };
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };

  return (
    <div className="fixed bottom-3 right-3 z-40 flex max-w-[calc(100vw-1.5rem)] flex-col items-end gap-2">
      {open && (
        <section id="radar-webchat" role="dialog" aria-label={`Atendimento de ${name}`} onKeyDown={(e) => e.key === "Escape" && close()}
          className="flex max-h-[75dvh] w-[22rem] max-w-full flex-col border-2 border-stone-900 bg-white shadow-xl">
          <header className="flex items-center justify-between gap-2 border-b border-stone-300 px-3 py-2">
            <h2 className="font-bold">Atendimento {name}</h2>
            <button type="button" onClick={close} className="min-h-11 px-2 underline">Fechar</button>
          </header>
          <PrivacyNotice url={privacyUrl} className="bg-stone-100 px-3 py-2 text-xs">
            Este é um assistente automático, não uma pessoa. O que você escrever é usado só para atender o seu pedido.
            Guardamos as mensagens e, se você deixar, nome, empresa, telefone ou e-mail para retornar o contato.
            Não envie documentos, senhas ou dados sensíveis.
          </PrivacyNotice>
          <div role="log" aria-live="polite" className="min-h-24 flex-1 space-y-2 overflow-y-auto px-3 py-2 text-sm">
            {!state?.messages.length && <p>Conte o que você precisa: produto, quantidade e data.</p>}
            {state?.messages.map((m, i) => (
              <p key={i} className={`whitespace-pre-wrap break-words p-2 ${m.from === "visitor" ? "ml-6 bg-emerald-50" : "mr-6 bg-stone-100"}`}>
                <strong className="block text-xs">{WHO[m.from]}</strong>{m.text}
              </p>
            ))}
            {state?.handoff && <p className="text-xs">Uma pessoa da equipe vai continuar este atendimento.</p>}
            <div ref={end} />
          </div>
          {state?.needsContact && !state.identified && (
            <form onSubmit={identify} className="max-h-60 space-y-2 overflow-y-auto border-t border-stone-300 px-3 py-2 text-sm">
              <label className="block">Seu nome<input name="name" required minLength={2} maxLength={120} autoComplete="name" className={field} /></label>
              <label className="block">Empresa (opcional)<input name="company" maxLength={160} autoComplete="organization" className={field} /></label>
              <label className="block">Telefone com DDD<input name="phone" type="tel" maxLength={30} autoComplete="tel" className={field} /></label>
              <label className="block">ou e-mail<input name="email" type="email" maxLength={160} autoComplete="email" className={field} /></label>
              <button disabled={busy} className="min-h-11 w-full border-2 border-stone-900 font-semibold">Deixar contato</button>
            </form>
          )}
          {error && <p role="alert" className="bg-amber-100 px-3 py-1 text-sm">{error}</p>}
          <form onSubmit={send} className="flex gap-2 border-t border-stone-300 p-2">
            <label className="flex-1"><span className="sr-only">Sua mensagem</span>
              <textarea ref={input} value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={1000} className={field}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) send(e); }} />
            </label>
            <button disabled={busy || !text.trim()} className="min-h-11 bg-stone-900 px-3 font-semibold text-white disabled:opacity-50">Enviar</button>
          </form>
        </section>
      )}
      <button ref={button} type="button" aria-expanded={open} aria-controls="radar-webchat" onClick={() => (open ? close() : setOpen(true))}
        className="min-h-11 bg-stone-900 px-4 py-2 font-semibold text-white shadow-lg">
        {open ? "Ocultar chat" : "Falar no chat"}
      </button>
    </div>
  );
}
