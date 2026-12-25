"use client";
import { useActionState } from "react";
import { buttonCls, Card, Field, ghostCls, inputCls } from "@/components/ui";
import { readOperationSite, saveProfile } from "./profile-actions";

export function SiteProfile({ website, saved, canEdit }: { website: string; saved: string; canEdit: boolean }) {
  const [state, read, pending] = useActionState(readOperationSite, { run: 0 });
  const result = state.result;
  const draft = result && "profile" in result ? result : null;
  return (
    <Card title="Perfil do negócio para a IA">
      <p className="mb-3 text-sm text-stone-600">
        A IA lê o site {website ? <strong>{website}</strong> : "informado em Marca (preencha e salve primeiro)"} e resume o que a operação vende,
        para quem e em quais ocasiões. O texto salvo orienta a busca inteligente e a sugestão de produtos.
      </p>
      {canEdit && (
        <form action={read} className="mb-3">
          <button className={ghostCls} disabled={pending || !website}>{pending ? "Lendo o site…" : "Ler site"}</button>
        </form>
      )}
      {result && "error" in result && <p role="alert" className="mb-3 rounded-md bg-amber-50 p-3 text-sm text-amber-900">{result.error}</p>}
      {draft && <p role="status" className="mb-3 text-sm text-emerald-900">{draft.pages} página(s) lida(s). Revise o texto e salve.</p>}
      <form action={saveProfile} className="grid gap-3">
        <Field label="Perfil">
          <textarea key={state.run} className={inputCls} name="ai_profile" rows={8} maxLength={2000} readOnly={!canEdit}
            defaultValue={draft?.profile ?? saved} />
        </Field>
        {canEdit && <button className={buttonCls + " justify-self-start"} disabled={pending}>Salvar perfil</button>}
      </form>
    </Card>
  );
}
