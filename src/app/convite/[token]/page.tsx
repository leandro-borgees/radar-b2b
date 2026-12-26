import type { Metadata } from "next";
import { buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls } from "@/components/ui";
import { ROLE_LABEL } from "@/lib/roles";
import { userClient } from "@/lib/supabase/server";
import { findPendingInvite } from "@/modules/crm/invite";
import { acceptInvite, inviteSignIn, inviteSignOut, inviteSignUp } from "./actions";

export const metadata: Metadata = { title: "Convite", referrer: "same-origin", robots: { index: false, follow: false } };

export default async function Page({ params, searchParams }:
  { params: Promise<{ token: string }>; searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { token } = await params;
  const invite = await findPendingInvite(token);
  if (!invite) {
    return <main className="mx-auto max-w-sm p-8"><h1 className="mb-4 text-2xl font-semibold">Convite</h1><Empty>Convite inválido, expirado ou já utilizado. Peça um novo ao proprietário.</Empty></main>;
  }
  const { data: { user } } = await (await userClient()).auth.getUser();
  const matches = !!user?.email_confirmed_at && user.email?.toLowerCase() === invite.email;
  const hidden = <input type="hidden" name="token" value={token} />;
  const fields = (autoComplete: string) => (
    <>
      {hidden}
      <Field label="E-mail que recebeu o convite"><input className={inputCls} type="email" name="email" autoComplete="email" required /></Field>
      <Field label="Senha"><input className={inputCls} type="password" name="password" autoComplete={autoComplete} minLength={8} required /></Field>
    </>
  );
  return (
    <main className="mx-auto max-w-sm space-y-4 p-6">
      <h1 className="text-2xl font-semibold">Convite para {invite.workspaceName}</h1>
      <p className="text-sm">Papel: {ROLE_LABEL[invite.role]}</p>
      <Flash params={await searchParams} />
      {matches ? (
        <form action={acceptInvite}>{hidden}<button className={buttonCls + " w-full"}>Aceitar convite</button></form>
      ) : user ? (
        <Card>
          <p className="mb-3 text-sm">A conta conectada não é a que recebeu este convite, ou o e-mail ainda não foi confirmado.</p>
          <form action={inviteSignOut}>{hidden}<button className={ghostCls}>Sair e usar outra conta</button></form>
        </Card>
      ) : (
        <>
          <Card title="Já tenho conta"><form action={inviteSignIn} className="space-y-3">{fields("current-password")}<button className={buttonCls + " w-full"}>Entrar</button></form></Card>
          <Card title="Criar meu acesso"><form action={inviteSignUp} className="space-y-3">{fields("new-password")}<button className={ghostCls + " w-full"}>Criar acesso</button></form></Card>
        </>
      )}
    </main>
  );
}
