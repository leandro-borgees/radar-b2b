import Link from "next/link";
import { buttonCls, Field, Flash, inputCls } from "@/components/ui";
import { signIn } from "./actions";

export default async function Page({ searchParams }: { searchParams: Promise<{ erro?: string; ok?: string }> }) {
  return (
    <main className="mx-auto max-w-sm p-8">
      <h1 className="mb-4 text-2xl font-semibold">Radar B2B</h1>
      <Flash params={await searchParams} />
      <form action={signIn} className="space-y-3">
        <Field label="E-mail"><input className={inputCls} name="email" type="email" autoComplete="email" required /></Field>
        <Field label="Senha"><input className={inputCls} name="password" type="password" autoComplete="current-password" required /></Field>
        <button className={buttonCls + " w-full"}>Entrar</button>
      </form>
      <p className="mt-4 text-sm"><Link className="underline" href="/senha">Esqueci a senha</Link></p>
    </main>
  );
}
