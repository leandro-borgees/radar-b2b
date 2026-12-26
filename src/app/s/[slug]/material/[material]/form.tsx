"use client";
import { useState } from "react";
import { PrivacyNotice } from "../../privacy-notice";
import { readTracking } from "../../tracking";

const input = "w-full border-2 border-stone-900 bg-white px-3 py-3 text-base";

export function CaptureForm(props: { slug: string; material: string; company: string; idempotencyKey: string; privacyUrl?: string }) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [token, setToken] = useState("");

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSending(true);
    setError("");
    const body = new FormData(e.currentTarget);
    for (const [k, v] of Object.entries(readTracking())) body.set(k, v);
    try {
      const res = await fetch("/api/public/material", { method: "POST", body });
      const data = await res.json();
      if (res.ok) setToken(data.token);
      else setError(data.error);
    } catch {
      setError("Não foi possível enviar. Verifique a conexão e tente de novo.");
    }
    setSending(false);
  }

  if (token) {
    return (
      <div role="status" className="space-y-3 border-2 border-stone-900 bg-white p-5">
        <p>Pronto. O link vale por 7 dias.</p>
        <a className="block bg-[var(--brand)] px-4 py-3 text-center font-bold text-white" href={`/api/public/material?t=${token}`}>Baixar em PDF</a>
        <a className="block underline" href={`/api/public/material?t=${token}&formato=html`}>Ler em versão acessível (HTML)</a>
      </div>
    );
  }
  return (
    <form onSubmit={submit} className="space-y-3">
      <input type="hidden" name="slug" value={props.slug} />
      <input type="hidden" name="material" value={props.material} />
      <input type="hidden" name="idempotency_key" value={props.idempotencyKey} />
      <input className="hidden" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" />
      <label className="block"><span className="mb-1 block text-sm font-semibold">Nome</span><input className={input} name="name" required maxLength={120} autoComplete="name" /></label>
      <label className="block"><span className="mb-1 block text-sm font-semibold">WhatsApp com DDD</span><input className={input} name="phone" type="tel" required maxLength={30} autoComplete="tel" /></label>
      <label className="block"><span className="mb-1 block text-sm font-semibold">E-mail (opcional)</span><input className={input} name="email" type="email" maxLength={200} autoComplete="email" /></label>
      <label className="block"><span className="mb-1 block text-sm font-semibold">Empresa (opcional)</span><input className={input} name="company" maxLength={160} autoComplete="organization" /></label>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="marketing" className="mt-1" />Quero receber ofertas e novidades de {props.company} pelo WhatsApp (opcional). Posso cancelar respondendo SAIR.</label>
      <PrivacyNotice url={props.privacyUrl} className="text-sm text-stone-700">{props.company} usa estes dados para entregar o material e registrar seu interesse. Baixar não autoriza ofertas. Você pode pedir para ver, corrigir ou apagar seus dados.</PrivacyNotice>
      {error && <p role="alert" className="font-semibold text-red-700">{error}</p>}
      <button disabled={sending} className="bg-[var(--brand)] px-5 py-3 font-bold text-white">{sending ? "Enviando..." : "Receber material"}</button>
    </form>
  );
}
