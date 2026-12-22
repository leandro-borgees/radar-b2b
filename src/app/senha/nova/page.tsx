import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { buttonCls, Field, Flash, inputCls } from "@/components/ui";
import { setPassword } from "../actions";
import { recoverySession } from "../session";

export const metadata: Metadata = { title: "Nova senha", referrer: "same-origin", robots: { index: false, follow: false } };

export default async function Page({ searchParams }: { searchParams: Promise<{ erro?: string; ok?: string }> }) {
  if (!(await recoverySession())) redirect(`/senha?erro=${encodeURIComponent("Peça um link de recuperação para definir uma nova senha.")}`);
  return (
    <main className="mx-auto max-w-sm p-8">
      <h1 className="mb-4 text-2xl font-semibold">Nova senha</h1>
      <Flash params={await searchParams} />
      <form action={setPassword} className="space-y-3">
        <Field label="Nova senha"><input className={inputCls} name="password" type="password" autoComplete="new-password" minLength={8} maxLength={72} required /></Field>
        <Field label="Repita a nova senha"><input className={inputCls} name="confirm" type="password" autoComplete="new-password" minLength={8} maxLength={72} required /></Field>
        <button className={buttonCls + " w-full"}>Salvar senha</button>
      </form>
    </main>
  );
}
