"use client";
import { useEffect } from "react";
import { buttonCls } from "./ui";

/** Tela de erro das rotas. Em produção o Next não envia a mensagem original: mostra só o código. */
export function ErrorView({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => { console.error(error); }, [error]);
  const digest = (error as { digest?: string } | null)?.digest;
  return (
    <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-900">
      <h2 className="mb-1 font-medium">Não foi possível carregar esta tela</h2>
      <p className="mb-3">Tente de novo. Se continuar, avise o responsável{digest ? ` e informe o código ${digest}` : ""}.</p>
      <button type="button" className={buttonCls} onClick={() => retry()}>Tentar de novo</button>
    </div>
  );
}
