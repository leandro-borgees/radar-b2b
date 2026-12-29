"use client";
import { useRef, useState } from "react";
import { createClient } from "@supabase/supabase-js";
import type { CustomField, Variant } from "@/modules/site/form";
import type { FormConfig } from "@/modules/site/landing";
import { PrivacyNotice } from "./privacy-notice";
import { readTracking } from "./tracking";

type Optional = Exclude<keyof FormConfig, "custom">;
const input = "w-full border-2 border-stone-900 bg-white px-3 py-3 text-base";
function L({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="block"><span className="mb-1 block text-sm font-semibold">{label}</span>{children}</label>;
}

export function QuoteForm(props: {
  privacyUrl?: string;
  slug: string; idempotencyKey: string; product?: string; page?: string; variants?: Variant[]; fields?: CustomField[]; minQuantity?: number;
  variant?: string; versionId?: string; preview?: boolean;
  /** Kits apresentados na página. */
  kits?: { id: string; name: string }[];
  /** Configuração da página de campanha; sem ela o formulário é o padrão. */
  config?: FormConfig;
}) {
  const show = (key: Optional) => props.config?.[key] !== "hidden";
  const needs = (key: Optional) => props.config?.[key] === "required";
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState<{ protocol: string; ref: string; whatsapp: string | null } | null>(null);

  const started = useRef(false);
  /** Avisa uma vez que o preenchimento começou, sem enviar o que foi digitado. Respeita "não rastrear". */
  function start() {
    const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
    if (started.current || !props.page || props.preview || nav.globalPrivacyControl || nav.doNotTrack === "1") return;
    started.current = true;
    const body = new FormData();
    body.set("slug", props.slug);
    body.set("page", props.page);
    body.set("event", "start");
    void fetch("/api/public/page-view", { method: "POST", body, keepalive: true }).catch(() => {});
  }

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (props.preview) return;
    setSending(true);
    setError("");
    const body = new FormData(e.currentTarget);
    for (const [k, v] of Object.entries(readTracking())) body.set(k, v);
    try {
      // Anexo: vai direto ao Supabase (a hospedagem recusa corpos acima de 4,5 MB); o pedido leva só o caminho.
      const file = body.get("attachment");
      body.delete("attachment");
      if (file instanceof File && file.size) {
        const meta = new FormData();
        meta.set("slug", props.slug);
        meta.set("type", file.type);
        meta.set("size", String(file.size));
        const signed = await fetch("/api/public/quote/upload", { method: "POST", body: meta });
        const info = await signed.json();
        if (!signed.ok) {
          setError(info.error);
          setSending(false);
          return;
        }
        const sent = await createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
          { auth: { persistSession: false, autoRefreshToken: false } }).storage.from("private-files")
          .uploadToSignedUrl(info.path, info.token, file, { contentType: file.type });
        if (sent.error) {
          setError("Não foi possível enviar o anexo. Tente de novo.");
          setSending(false);
          return;
        }
        body.set("attachment_path", info.path);
        body.set("attachment_name", file.name);
      }
      const res = await fetch("/api/public/quote", { method: "POST", body });
      const data = await res.json();
      if (res.ok) setSent(data);
      else setError(data.error);
    } catch {
      setError("Não foi possível enviar. Verifique a conexão e tente de novo.");
    }
    setSending(false);
  }

  if (sent) {
    const text = `Olá! Enviei o pedido de cotação ${sent.protocol} pelo site. Ref: ${sent.ref}`;
    return (
      <div role="status" className="border-2 border-stone-900 bg-white p-5">
        <p className="text-sm">Pedido registrado. Seu protocolo:</p>
        <p className="my-2 font-mono text-3xl font-bold">{sent.protocol}</p>
        {sent.whatsapp ? (
          <a className="mt-3 block bg-emerald-800 px-4 py-3 text-center font-semibold text-white" target="_blank" rel="noopener noreferrer"
            href={`https://wa.me/${sent.whatsapp}?text=${encodeURIComponent(text)}`}
            onClick={() => {
              const body = new FormData();
              body.set("ref", sent.ref);
              void fetch("/api/public/whatsapp-click", { method: "POST", body, keepalive: true });
            }}>Continuar pelo WhatsApp</a>
        ) : <p className="text-sm">Vamos retornar pelo WhatsApp informado.</p>}
      </div>
    );
  }
  return (
    <form onSubmit={submit} onInput={start} className="grid gap-4 sm:grid-cols-2">
      <input type="hidden" name="slug" value={props.slug} />
      <input type="hidden" name="idempotency_key" value={props.idempotencyKey} />
      {props.product && <input type="hidden" name="product" value={props.product} />}
      {props.page && <input type="hidden" name="page" value={props.page} />}
      {props.variant && <input type="hidden" name="page_variant" value={props.variant} />}
      {props.versionId && <input type="hidden" name="page_version" value={props.versionId} />}
      <div aria-hidden="true" className="absolute -left-[9999px]"><input name="website" tabIndex={-1} autoComplete="off" /></div>
      <L label="Nome"><input className={input} name="name" required minLength={2} autoComplete="name" /></L>
      {show("company") && <L label="Empresa"><input className={input} name="company" required={needs("company")} autoComplete="organization" /></L>}
      <L label="WhatsApp com DDD"><input className={input} name="phone" type="tel" required autoComplete="tel" /></L>
      {show("quantity") && <L label={needs("quantity") ? "Quantidade" : "Quantidade (deixe vazio se não souber)"}>
        <input className={input} name="quantity" type="number" min={1} required={needs("quantity")} inputMode="numeric" placeholder={props.minQuantity && props.minQuantity > 1 ? `mínimo ${props.minQuantity}` : ""} />
      </L>}
      {show("city") && <L label="Cidade ou CEP"><input className={input} name="city" required={needs("city")} autoComplete="postal-code" /></L>}
      {show("needed_by") && <L label={needs("needed_by") ? "Prazo" : "Prazo (deixe vazio se indefinido)"}><input className={input} name="needed_by" type="date" required={needs("needed_by")} /></L>}
      {!!props.variants?.length && (
        <L label="Variação">
          <select className={input} name="variant"><option value="">Ainda não sei</option>{props.variants.map((v) => <option key={v.name}>{v.name}</option>)}</select>
        </L>
      )}
      {props.fields?.map((f) => (
        <L key={f.key} label={f.required ? f.label : `${f.label} (opcional)`}>
          {f.type === "select"
            ? <select className={input} name={`cf_${f.key}`} required={f.required}><option value="">Escolha</option>{f.options.map((o) => <option key={o}>{o}</option>)}</select>
            : <input className={input} name={`cf_${f.key}`} required={f.required} inputMode={f.type === "number" ? "decimal" : "text"} />}
        </L>
      ))}
      {props.config?.custom.map((f) => (
        <L key={`pf_${f.key}`} label={f.required ? f.label : `${f.label} (opcional)`}>
          {f.type === "select"
            ? <select className={input} name={`pf_${f.key}`} required={f.required}><option value="">Escolha</option>{f.options.map((o) => <option key={o}>{o}</option>)}</select>
            : <input className={input} name={`pf_${f.key}`} required={f.required} inputMode={f.type === "number" ? "decimal" : "text"} />}
        </L>
      ))}
      {show("description") && <div className="sm:col-span-2"><L label="O que você precisa?"><textarea className={input} name="description" rows={4} maxLength={2000} required={needs("description")} /></L></div>}
      {props.kits?.length === 1 && <label className="flex gap-2 text-sm font-semibold sm:col-span-2">
        <input type="checkbox" name="kit_interest" value={props.kits[0].id} />
        Quero orçamento do kit {props.kits[0].name}
      </label>}
      {(props.kits?.length ?? 0) > 1 && <div className="sm:col-span-2"><L label="Kit de interesse (opcional)">
        <select className={input} name="kit_interest"><option value="">Nenhum em especial</option>
          {props.kits!.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}</select>
      </L></div>}
      <label className="flex gap-2 text-sm sm:col-span-2">
        <input type="checkbox" name="whatsapp_consent" />
        Aceito receber pelo WhatsApp mensagens sobre este pedido. Posso cancelar respondendo SAIR.
      </label>
      {show("document") && <L label="CPF ou CNPJ (opcional)"><input className={input} name="document" inputMode="numeric" /></L>}
      {show("attachment") && <L label="Anexo (opcional, PNG/JPG/WEBP/PDF até 8 MB)"><input className={input} name="attachment" type="file" accept="image/png,image/jpeg,image/webp,application/pdf" /></L>}
      <PrivacyNotice url={props.privacyUrl} className="text-sm text-stone-600 sm:col-span-2">
        Seus dados são usados para responder este pedido e preparar o orçamento, junto com a origem da visita. Para pedir acesso, correção ou exclusão, fale com a empresa pelo mesmo canal.
      </PrivacyNotice>
      {error && <p role="alert" className="bg-red-100 p-3 text-red-900 sm:col-span-2">{error}</p>}
      <button disabled={sending || props.preview} className="bg-[var(--brand)] px-4 py-4 text-lg font-bold text-white disabled:opacity-60 sm:col-span-2">{sending ? "Enviando..." : "Enviar pedido"}</button>
    </form>
  );
}
