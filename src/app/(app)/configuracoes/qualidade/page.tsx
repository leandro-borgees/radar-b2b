import Link from "next/link";
import { Card, Empty, Flash, ghostCls, PageHeader, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { RESULT_LABEL, RULES, type Finding, type Result } from "@/modules/quality/rules";
import { performance } from "@/modules/quality/performance";
import { Back } from "../back";
import { PerformanceCard } from "./performance-card";
import { decideFinding } from "./actions";
import { PostChecks } from "./post-checks";

type Row = {
  id: string; channel: string; origin: string; result: Result; severity: "hard" | "soft"; findings: Finding[];
  status: string; attempts: number; created_at: string;
};
const CHANNEL: Record<string, string> = { whatsapp: "WhatsApp", email: "E-mail", webchat: "Chat do site", ad: "Anúncio", piece: "Peça", material: "Material" };
const STATUS: Record<string, string> = { open: "Retido", warned: "Enviado com aviso", released: "Liberado", dismissed: "Retido em definitivo" };
const SEVERITY = { hard: "Crítica", soft: "Revisão" };

export default async function Page({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { supabase, role, workspace } = await requireContext(["owner", "commercial_manager"]);
  const { data, error } = await supabase.from("quality_findings")
    .select("id,channel,origin,result,severity,findings,status,attempts,created_at")
    .eq("workspace_id", workspace.id).order("created_at", { ascending: false }).limit(200);
  const rows = (data ?? []) as Row[];
  const usage = await performance(supabase, workspace.id);
  const totals = new Map<string, { rule: Finding["rule"]; severity: Finding["severity"]; total: number; open: number; released: number }>();
  for (const r of rows) for (const f of r.findings) {
    const key = `${f.rule}:${f.severity}`;
    const t = totals.get(key) ?? { rule: f.rule, severity: f.severity, total: 0, open: 0, released: 0 };
    t.total++;
    if (r.status === "open") t.open++;
    if (r.status === "released") t.released++;
    totals.set(key, t);
  }
  return (
    <>
      <PageHeader title="Qualidade dos envios" hint="Conferência automática por regras antes de cada saída. Aprovação técnica não substitui a autorização comercial."><Back /></PageHeader>
      <Flash params={await searchParams} />
      <div className="mb-4"><PerformanceCard data={usage} /></div>
      <PostChecks db={supabase} ws={workspace.id} timezone={workspace.timezone} />
      {error ? <Empty>O registro do fiscal ainda não está disponível (migração 0033). As regras continuam valendo.</Empty>
        : !rows.length ? <Empty>Nenhum achado.</Empty> : (
          <div className="grid grid-cols-1 gap-4">
            <Card title="Por regra (últimos 200 itens)">
              <Table head={["Regra", "Gravidade", "Achados", "Retidos", "Liberados"]}>
                {[...totals.values()].sort((a, b) => b.total - a.total).map((t) => (
                  <tr key={`${t.rule}:${t.severity}`}><td>{RULES[t.rule]?.[0] ?? t.rule}</td><td>{SEVERITY[t.severity]}</td>
                    <td>{t.total}</td><td>{t.open}</td><td>{t.released}</td></tr>
                ))}
              </Table>
            </Card>
            <Table head={["Quando", "Canal", "Resultado", "Situação", "Regras e correção", ""]}>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="whitespace-nowrap">{date(r.created_at, workspace.timezone)}</td>
                  <td>{CHANNEL[r.channel]}<br /><span className="text-xs text-stone-600">{r.origin === "human" ? "Pessoa" : "Automático"}</span></td>
                  <td>{RESULT_LABEL[r.result]}</td>
                  <td>{STATUS[r.status]}{r.attempts > 1 && <><br /><span className="text-xs text-stone-600">{r.attempts} tentativas</span></>}</td>
                  <td className="max-w-md break-words text-xs">
                    {r.findings.map((f, i) => (
                      <p key={i}><b>{RULES[f.rule]?.[0] ?? f.rule}</b>{f.evidence && `: ${f.evidence}`}. {f.fix}</p>
                    ))}
                  </td>
                  <td>
                    {role === "owner" && r.status === "open" && (
                      <form action={decideFinding} className="flex flex-wrap gap-2">
                        <input type="hidden" name="id" value={r.id} />
                        {r.severity === "soft" && r.channel !== "webchat" && <button className={ghostCls} name="decision" value="released">Liberar</button>}
                        <button className={ghostCls} name="decision" value="dismissed">Manter retido</button>
                      </form>
                    )}
                  </td>
                </tr>
              ))}
            </Table>
            <p className="text-sm text-stone-600">Para corrigir, edite o rascunho em <Link className="underline" href="/cadencias">Cadências</Link> ou escreva outra mensagem na conversa: o texto novo é conferido de novo.</p>
          </div>
        )}
    </>
  );
}
