import type { SupabaseClient } from "@supabase/supabase-js";
import { Card, ghostCls, Table } from "@/components/ui";
import { date } from "@/lib/format";
import { POST_RULES, type PostRule } from "@/modules/quality/post-execution";
import { checkExecutions, decidePostCheck } from "./post-actions";

type Row = { id: string; rule: PostRule; evidence: string; agent: string | null; process: string | null; skill_id: string | null; created_at: string };

/** Achados depois da execução. Sem a migração 0063 o quadro não aparece. */
export async function PostChecks({ db, ws, timezone }: { db: SupabaseClient; ws: string; timezone: string }) {
  const { data, error } = await db.from("post_checks").select("id,rule,evidence,agent,process,skill_id,created_at")
    .eq("workspace_id", ws).eq("status", "open").order("created_at", { ascending: false }).limit(100);
  if (error) return null;
  const rows = (data ?? []) as Row[];
  return (
    <div className="mb-4">
      <Card title="Depois da execução">
        <form action={checkExecutions} className="mb-2"><button className={ghostCls}>Conferir agora</button></form>
        {!rows.length ? <p className="text-sm text-stone-600">Nenhum achado em aberto.</p> : (
          <Table head={["Quando", "Achado", "Origem", ""]}>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="whitespace-nowrap">{date(r.created_at, timezone)}</td>
                <td>{POST_RULES[r.rule]?.[0] ?? r.rule}{r.evidence && <span className="text-xs text-stone-600"> ({r.evidence})</span>}</td>
                <td className="text-xs">{[r.agent && `agente ${r.agent}`, r.skill_id && "Skill", r.process && `processo ${r.process}`].filter(Boolean).join(", ") || "não identificada"}</td>
                <td>
                  <form action={decidePostCheck} className="flex flex-wrap gap-2">
                    <input type="hidden" name="id" value={r.id} />
                    <button className={ghostCls} name="status" value="resolved">Resolvido</button>
                    <button className={ghostCls} name="status" value="false_positive">Falso positivo</button>
                  </form>
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </div>
  );
}
