"use client";
import { ErrorView } from "@/components/error-view";
import "./globals.css";

/** Erro no layout raiz: precisa do próprio html e body. */
export default function GlobalError(props: { error: unknown; retry: () => void }) {
  return (
    <html lang="pt-BR">
      <body><title>Erro</title><main className="mx-auto max-w-md p-8"><ErrorView {...props} /></main></body>
    </html>
  );
}
