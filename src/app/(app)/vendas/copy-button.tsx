"use client";
import { useState } from "react";

/** Para navegadores que negam o acesso direto à área de transferência. */
function copyBySelection(text: string) {
  const area = document.createElement("textarea");
  area.value = text;
  document.body.appendChild(area);
  area.select();
  const ok = document.execCommand("copy");
  area.remove();
  return ok;
}

export function CopyButton({ text }: { text: string }) {
  const [status, setStatus] = useState("");
  return (
    <>
      <button type="button" className="underline" onClick={async () => {
        try { await navigator.clipboard.writeText(text); setStatus("Copiado"); }
        catch { setStatus(copyBySelection(text) ? "Copiado" : "Não foi possível copiar"); }
      }}>Copiar texto</button>
      <span role="status" className="text-stone-600">{status}</span>
    </>
  );
}
