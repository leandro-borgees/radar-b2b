import Link from "next/link";
import { Badge, buttonCls, ghostCls, inputCls } from "@/components/ui";
import { date } from "@/lib/format";
import { NONE, type ApprovalView } from "@/modules/agents/approval-view";
import type { Rejection } from "@/modules/agents/rejection";
import { decide } from "./actions";

export type Approval = {
  id: string; action_kind: string; subject: string; title: string; content: Record<string, unknown>; content_hash: string;
  amount_cents: number | null; status: string; expires_at: string; created_at: string; decided_at: string | null; used_at: string | null;
};
export const APPROVAL_COLUMNS = "id,action_kind,subject,title,content,content_hash,amount_cents,status,expires_at,created_at,decided_at,used_at";
const STATUS: Record<string, string> = { pending: "Pendente", approved: "Aprovada", rejected: "Reprovada", revoked: "Revogada", used: "Utilizada" };
const isPast = (iso: string) => Date.parse(iso) <= Date.now();

export function ApprovalItem({ a, view, rejection, timeZone, canDecide, from }: {
  a: Approval; view: ApprovalView; rejection?: Rejection; timeZone: string; canDecide: boolean; from?: "aprovacoes";
}) {
  const expired = ["pending", "approved"].includes(a.status) && isPast(a.expires_at);
  const open = a.status === "pending" && !expired;
  const hidden = (
    <>
      <input type="hidden" name="id" value={a.id} />
      <input type="hidden" name="hash" value={a.content_hash} />
      {from && <input type="hidden" name="back" value={from} />}
    </>
  );
  const facts: [string, string][] = [
    ["O que será feito", view.what], ["Destinatário ou alvo", view.target], ["Custo ou valor", view.cost],
    ["Motivo", view.reason], ["Risco deste tipo de ação", view.risk], ["Validade", `até ${date(a.expires_at, timeZone)}`],
  ];
  return (
    <li className="rounded-lg border border-stone-200 bg-white p-3 text-sm break-words">
      <p className="font-medium">{a.title}</p>
      <p className="mt-1 flex flex-wrap gap-2">
        <Badge tone={open ? "warn" : "neutral"}>{expired ? "Vencida" : STATUS[a.status] ?? a.status}</Badge>
        <span>{view.kind}</span>
      </p>
      {view.warning && <p role="alert" className="mt-2 rounded-md bg-amber-50 p-2 text-amber-900">{view.warning}</p>}
      <dl className="mt-2 space-y-1">
        {facts.map(([label, value]) => (
          <div key={label}><dt className="inline font-medium">{label}: </dt><dd className="inline whitespace-pre-wrap">{value}</dd></div>
        ))}
      </dl>
      {view.changes.length > 0 && (
        <ul className="mt-2 space-y-1">
          {view.changes.map(([label, before, after]) => (
            <li key={label}>
              <span className="font-medium">{label}</span>
              <p className="whitespace-pre-wrap text-stone-600">Antes: {before}</p>
              <p className="whitespace-pre-wrap">Depois: {after}</p>
            </li>
          ))}
        </ul>
      )}
      {view.content.length > 0 && (
        <dl className="mt-2 max-h-72 overflow-auto rounded-md bg-stone-50 p-2">
          {view.content.map(([label, value]) => (
            <div key={label} className="py-1"><dt className="font-medium">{label}</dt><dd className="whitespace-pre-wrap">{value}</dd></div>
          ))}
        </dl>
      )}
      <details className="mt-2">
        <summary className="cursor-pointer py-1 text-stone-600">Conteúdo completo (técnico)</summary>
        <pre className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-md bg-stone-50 p-2 text-xs">{JSON.stringify(a.content, null, 2)}</pre>
        <p className="mt-1 text-xs text-stone-500">Versão do conteúdo: {a.content_hash.slice(0, 12)}</p>
      </details>
      {a.status === "rejected" && (
        <p className="mt-2">
          <span className="font-medium">{rejection?.correction ? "Correção pedida: " : "Motivo da reprovação: "}</span>{rejection?.reason ?? NONE}
          {rejection?.correction && view.redo && <> <Link className="underline" href={view.redo.href}>{view.redo.label}</Link></>}
        </p>
      )}
      {open && (canDecide ? (
        <>
          <form action={decide} className="mt-2">
            {hidden}
            <button className={buttonCls} name="decision" value="approve">Aprovar</button>
          </form>
          <details className="mt-2">
            <summary className="cursor-pointer py-1 font-medium">Reprovar{view.redo ? " ou pedir correção" : ""}</summary>
            <form action={decide} className="mt-2 space-y-2">
              {hidden}
              <label className="block">Motivo<textarea name="reason" required minLength={3} maxLength={500} rows={2} className={inputCls} /></label>
              <div className="flex flex-wrap gap-2">
                <button className={ghostCls} name="decision" value="reject">Reprovar</button>
                {view.redo && <button className={ghostCls} name="decision" value="correct">Pedir correção</button>}
              </div>
              {view.redo && <p className="text-stone-600">Pedir correção reprova este pedido e registra o que ajustar. Nada é refeito sozinho: um novo pedido precisa ser enviado.</p>}
            </form>
          </details>
        </>
      ) : <p className="mt-2 text-stone-600">Somente o proprietário pode decidir.</p>)}
    </li>
  );
}
