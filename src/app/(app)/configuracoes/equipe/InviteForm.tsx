"use client";
import { useActionState } from "react";
import { buttonCls, Field, inputCls } from "@/components/ui";
import { ROLE_LABEL, ROLES } from "@/lib/roles";
import { createInvite } from "./actions";

export function InviteForm({ partners }: { partners: { id: string; name: string }[] }) {
  const [state, action, pending] = useActionState(createInvite, {});
  return (
    <>
      <form action={action} className="grid gap-3 sm:grid-cols-2">
        <Field label="E-mail da pessoa"><input className={inputCls} type="email" name="email" required /></Field>
        <Field label="Papel"><select className={inputCls} name="role" defaultValue="sales">
          {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}</select></Field>
        <Field label="Parceiro (somente para o papel de parceiro)"><select className={inputCls} name="partner_id"><option value="">Nenhum</option>
          {partners.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
        <Field label="Validade em dias"><input className={inputCls} type="number" name="days" min={1} max={30} defaultValue={7} required /></Field>
        <button className={buttonCls + " sm:col-span-2"} disabled={pending}>Gerar convite</button>
      </form>
      {state.error && <p role="alert" className="mt-3 text-sm text-red-900">{state.error}</p>}
      {state.link && (
        <div role="status" className="mt-3 rounded-md bg-emerald-50 p-3 text-sm">
          <p>Copie agora e envie à pessoa. O link não será mostrado de novo.</p>
          <input className={inputCls + " mt-2"} readOnly value={state.link} aria-label="Link do convite" onFocus={(e) => e.target.select()} />
        </div>
      )}
    </>
  );
}
