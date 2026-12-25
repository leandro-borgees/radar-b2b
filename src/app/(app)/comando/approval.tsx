import { Badge, buttonCls, ghostCls } from "@/components/ui";
import { brl, date } from "@/lib/format";
import { decide } from "./actions";

export type Approval = {
  id: string; action_kind: string; subject: string; title: string; content: Record<string, unknown>; content_hash: string;
  amount_cents: number | null; status: string; expires_at: string; created_at: string; decided_at: string | null; used_at: string | null;
};
export const APPROVAL_COLUMNS = "id,action_kind,subject,title,content,content_hash,amount_cents,status,expires_at,created_at,decided_at,used_at";
const STATUS: Record<string, string> = { pending: "Pendente", approved: "Aprovada", rejected: "Reprovada", revoked: "Revogada", used: "Utilizada" };
const isPast = (iso: string) => Date.parse(iso) <= Date.now();

export function ApprovalItem({ a, timeZone, canDecide, from }: { a: Approval; timeZone: string; canDecide: boolean; from?: "aprovacoes" }) {
  const expired = ["pending", "approved"].includes(a.status) && isPast(a.expires_at);
  const open = a.status === "pending" && !expired;
  return (
    <li className="rounded-lg border border-stone-200 bg-white p-3 text-sm">
      <p className="font-medium">{a.title}</p>
      <p className="mt-1 flex flex-wrap gap-2">
        <Badge tone={open ? "warn" : "neutral"}>{expired ? "Vencida" : STATUS[a.status] ?? a.status}</Badge>
        <span>Valor: {a.amount_cents === null ? "não informado" : brl(a.amount_cents)}</span>
        <span>Vale até {date(a.expires_at, timeZone)}</span>
      </p>
      <p className="mt-1 break-words text-stone-600">Ação: {a.action_kind} · Assunto: {a.subject}</p>
      <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-md bg-stone-50 p-2 text-xs">{JSON.stringify(a.content, null, 2)}</pre>
      <p className="mt-1 text-xs text-stone-500">Versão do conteúdo: {a.content_hash.slice(0, 12)}</p>
      {open && (canDecide ? (
        <form action={decide} className="mt-2 flex gap-2">
          <input type="hidden" name="id" value={a.id} />
          <input type="hidden" name="hash" value={a.content_hash} />
          {from && <input type="hidden" name="back" value={from} />}
          <button className={buttonCls} name="decision" value="approve">Aprovar</button>
          <button className={ghostCls} name="decision" value="reject">Reprovar</button>
        </form>
      ) : <p className="mt-2 text-stone-600">Somente o proprietário pode decidir.</p>)}
    </li>
  );
}
