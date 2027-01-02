"use client";
import { useState, useTransition } from "react";
import { createClient } from "@supabase/supabase-js";

type Prepared = { path: string; token: string } | { error: string };

/** Envia o arquivo direto ao Supabase e só então chama a ação do servidor com o caminho gravado. */
export function DirectUploadForm({ prepare, finalize, hidden, accept, button, className, buttonClassName, inputClassName, label }: {
  prepare: (form: FormData) => Promise<Prepared>;
  finalize: (form: FormData) => Promise<void>;
  hidden: Record<string, string>;
  accept: string; button: string; label: string;
  className?: string; buttonClassName?: string; inputClassName?: string;
}) {
  const [error, setError] = useState("");
  const [pending, start] = useTransition();

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const file = (e.currentTarget.elements.namedItem("file") as HTMLInputElement).files?.[0];
    if (!file) return setError("Escolha um arquivo.");
    setError("");
    start(async () => {
      const meta = new FormData();
      for (const [k, v] of Object.entries(hidden)) meta.set(k, v);
      meta.set("type", file.type);
      meta.set("size", String(file.size));
      const prepared = await prepare(meta);
      if ("error" in prepared) return setError(prepared.error);
      const storage = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
        { auth: { persistSession: false, autoRefreshToken: false } }).storage.from("private-files");
      const sent = await storage.uploadToSignedUrl(prepared.path, prepared.token, file, { contentType: file.type });
      if (sent.error) return setError("Não foi possível enviar o arquivo. Tente de novo.");
      const done = new FormData();
      for (const [k, v] of Object.entries(hidden)) done.set(k, v);
      done.set("path", prepared.path);
      done.set("file_name", file.name);
      await finalize(done);
    });
  }

  return (
    <form onSubmit={submit} className={className}>
      <input type="file" name="file" required accept={accept} aria-label={label} className={(inputClassName ?? "") + " w-full min-w-0 sm:w-auto"} disabled={pending} />
      <button className={buttonClassName} disabled={pending}>{pending ? "Enviando…" : button}</button>
      {error && <p role="alert" className="w-full text-sm text-red-700">{error}</p>}
    </form>
  );
}
