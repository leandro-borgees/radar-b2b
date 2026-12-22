import type { Metadata } from "next";
import Link from "next/link";
import { buttonCls, Field, Flash, inputCls } from "@/components/ui";
import { requestReset } from "./actions";

export const metadata: Metadata = { title: "Esqueci a senha", robots: { index: false, follow: false } };

export default async function Page({ searchParams }: { searchParams: Promise<{ erro?: string; ok?: string }> }) {
  return (
    <main className="mx-auto max-w-sm p-8">
      <h1 className="mb-2 text-2xl font-semibold">Esqueci a senha</h1>
      <p className="mb-4 text-sm text-stone-600">Informe o e-mail da sua conta para receber o link de recuperação.</p>
      <Flash params={await searchParams} />
      <form action={requestReset} className="space-y-3">
        <Field label="E-mail"><input className={inputCls} name="email" type="email" autoComplete="email" required /></Field>
        <button className={buttonCls + " w-full"}>Enviar link</button>
      </form>
      <p className="mt-4 text-sm"><Link className="underline" href="/login">Voltar para entrar</Link></p>
    </main>
  );
}
