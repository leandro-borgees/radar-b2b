import Link from "next/link";
import { Badge, Card, Field, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { parseSteps, type Step } from "@/modules/cadence/rules";
import { diffText } from "@/modules/learning/diff";
import { versions, type ChangeRow } from "@/modules/learning/suggestions";
import { MAX_PROMPT, PROMPTS, readText, type TextKey, type TextValue } from "@/modules/learning/texts";
import { decideText, draftText, restoreText } from "./actions";

const show = (v: TextValue) => (typeof v === "string" ? v || "(sem orientação)"
  : v.map((s) => `D${s.day} ${s.title}${s.template ? `: ${s.template}` : ""}`).join("\n"));
/** O que muda ao trocar o texto em uso por esta versão. */
const Diff = ({ from, to }: { from: TextValue; to: TextValue }) => {
  const text = (v: TextValue) => (typeof v === "string" ? v : show(v));
  return diffText(text(from), text(to), typeof to === "string" ? "word" : "line").map((p, i) => (
    p.op === "add" ? <ins key={i} className="bg-emerald-100 text-emerald-900">{p.text}</ins>
      : p.op === "del" ? <del key={i} className="bg-red-100 text-red-900">{p.text}</del>
        : <span key={i}>{p.text}</span>
  ));
};

export default async function Page({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const params = await searchParams;
  const { supabase, workspace, role } = await requireContext(["owner", "commercial_manager"]);
  const ws = workspace.id, owner = role === "owner";
  const [cadences, trail] = await Promise.all([
    supabase.from("cadences").select("id,name,steps").eq("workspace_id", ws).order("name").limit(50),
    supabase.from("strategy_changes").select("id,area,before,after,status,created_at").eq("workspace_id", ws)
      .in("area", ["cadence", "other"]).order("created_at", { ascending: false }).limit(300),
  ]);
  if (cadences.error || trail.error) throw new Error((cadences.error ?? trail.error)!.message);
  const items: { key: TextKey; name: string; value: TextValue }[] = [
    ...await Promise.all((Object.keys(PROMPTS) as (keyof typeof PROMPTS)[]).map(async (p) =>
      ({ key: `prompt:${p}` as TextKey, name: PROMPTS[p], value: await readText(supabase, ws, `prompt:${p}`) }))),
    ...cadences.data.map((c) => ({ key: `cadence:${c.id}` as TextKey, name: `Cadência ${c.name}`, value: parseSteps(c.steps) })),
  ];
  const history = versions(trail.data as ChangeRow[], Object.fromEntries(items.map((i) => [i.key, i.value])));
  const action = (fn: (f: FormData) => Promise<void>, id: string, label: string, decision?: string) => (
    <form action={fn}>
      <input type="hidden" name="id" value={id} />{decision && <input type="hidden" name="decision" value={decision} />}
      <button className={ghostCls}>{label}</button>
    </form>
  );

  return (
    <>
      <PageHeader title="Textos e cadências" hint="Rascunho, versão vigente e restauração. Só o proprietário altera.">
        <Link className={ghostCls} href="/resultados/estrategia">Voltar</Link>
      </PageHeader>
      <Flash params={params} />
      <div className="space-y-3">
        {items.map((item) => {
          const mine = history.filter((v) => (v.after as { text_key?: string }).text_key === item.key);
          return (
            <Card key={item.key} title={item.name}>
              <p className="whitespace-pre-line break-words text-sm">{show(item.value)}</p>
              {owner && (
                <details className="mt-2 text-sm"><summary className="cursor-pointer">Criar rascunho</summary>
                  <form action={draftText} className="mt-2 space-y-2">
                    <input type="hidden" name="key" value={item.key} />
                    {typeof item.value === "string" ? (
                      <Field label="Orientação (tom e estilo; não libera preço nem prazo)">
                        <textarea className={inputCls} name="value" rows={3} maxLength={MAX_PROMPT} defaultValue={item.value} />
                      </Field>
                    ) : (item.value as Step[]).map((s, i) => (
                      <fieldset key={i} className="grid gap-2 border-t border-stone-100 pt-2 sm:grid-cols-3">
                        <Field label={`Dia do passo ${i + 1}`}><input className={inputCls} type="number" min={0} max={365} name={`day_${i}`} defaultValue={s.day} /></Field>
                        <Field label="Título"><input className={inputCls} name={`title_${i}`} defaultValue={s.title} required /></Field>
                        <label className="block sm:col-span-3"><span className="mb-1 block text-stone-700">Mensagem</span>
                          <textarea className={inputCls} name={`template_${i}`} rows={2} maxLength={1000} defaultValue={s.template} /></label>
                      </fieldset>
                    ))}
                    <Field label="Motivo"><input className={inputCls} name="reason" maxLength={500} /></Field>
                    <button className={ghostCls}>Salvar rascunho</button>
                  </form>
                </details>
              )}
              {mine.length > 0 && (
                <ul className="mt-2 space-y-2 text-sm">
                  {mine.slice(0, 10).map((v) => (
                    <li key={v.id}>
                      <div className="flex flex-wrap items-center gap-2">
                        <span>v{v.number}</span><Badge>{v.state}</Badge><span>{date(v.created_at)}</span>
                        {owner && v.state === "rascunho" && <>{action(decideText, v.id, "Aplicar", "applied")}{action(decideText, v.id, "Descartar", "rejected")}</>}
                        {owner && (v.state === "substituída" || v.state === "revertida") && action(restoreText, v.id, "Restaurar")}
                      </div>
                      <details><summary className="cursor-pointer text-xs text-stone-600">Comparar com o texto em uso</summary>
                        <p className="whitespace-pre-wrap break-words text-xs text-stone-600">
                          <Diff from={item.value} to={(v.after as { value: TextValue }).value} />
                        </p>
                        <p className="mt-1 text-xs text-stone-600">Riscado sai e destacado entra se esta versão passar a valer.</p>
                      </details>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          );
        })}
      </div>
    </>
  );
}
