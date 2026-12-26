import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, buttonCls, Card, Field, Flash, ghostCls, inputCls, PageHeader, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { adminClient } from "@/lib/supabase/admin";
import { date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { AGENTS, agentDef } from "@/modules/agents/registry";
import { diffText } from "@/modules/learning/diff";
import { listProcesses } from "@/modules/processes/service";
import { activeSkill, CONSUMERS, slaStatus } from "@/modules/skills/active";
import { AUTONOMY, EXAMPLE_KIND, SKILL_TOOLS, STATUS } from "@/modules/skills/contract";
import { representable } from "@/modules/skills/examples-form";
import { fieldsText, LISTS, specText } from "@/modules/skills/form";
import { getSkill, listSkills } from "@/modules/skills/service";
import { ExampleFields } from "./examples";
import { clone, execute, publish, resume, rollback, save, submit, suspend, test } from "../actions";

type Params = { v?: string; ok?: string; erro?: string };
const STATE_RUN: Record<string, string> = { ok: "concluída", rejected: "recusada", failed: "falhou", no_ai: "sem IA" };

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Params> }) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const { supabase, workspace, role } = await requireContext(COMMERCIAL);
  const found = await getSkill(supabase, workspace.id, id).catch(() => null);
  if (!found) notFound();
  const { skill, versions } = found;
  const [all, runs] = await Promise.all([
    listSkills(supabase, workspace.id),
    supabase.from("skill_runs").select("id,version_id,task_id,dry_run,status,model,error,created_at")
      .eq("workspace_id", workspace.id).eq("skill_id", id).order("created_at", { ascending: false }).limit(20),
  ]);
  if (runs.error) throw new Error(runs.error.message);
  // Sem as tabelas de processos, a lista só não inclui processos.
  const processes = await listProcesses(supabase, workspace.id).catch(() => []);
  const taskIds = runs.data.flatMap((r) => (r.task_id ? [r.task_id as string] : []));
  const tasks = taskIds.length
    ? await supabase.from("agent_tasks").select("id,status,created_at,finished_at").eq("workspace_id", workspace.id).in("id", taskIds)
    : { data: [], error: null };
  if (tasks.error) throw new Error(tasks.error.message);
  /** SLA só cobra quem ainda espera uma pessoa; o prazo é o da versão executada. */
  const overdue = (taskId: string | null, versionId: string) => {
    const task = tasks.data?.find((t) => t.id === taskId), minutes = versions.find((v) => v.id === versionId)?.content.slaMinutes;
    if (!task || !minutes) return null;
    const sla = slaStatus(task as { status: string; created_at: string; finished_at: string | null }, minutes);
    return sla.open && sla.late ? `SLA estourado: ${sla.elapsed} de ${sla.minutes} min` : null;
  };
  const authors = new Map(await Promise.all([...new Set(versions.flatMap((v) => v.author_id ?? []))].map(async (u) =>
    [u, (await adminClient().auth.admin.getUserById(u)).data.user?.email ?? "pessoa que saiu da equipe"] as const)));
  const inUse = await activeSkill(supabase, workspace.id, skill.slug);
  const latest = versions[0], live = versions.find((v) => v.status === "published");
  const shown = versions.find((v) => v.id === query.v) ?? latest, spec = shown.content;
  const owner = role === "owner", manage = owner || role === "commercial_manager";
  const editable = latest.status === "draft" || latest.status === "testing";
  const consumers = [
    ...(CONSUMERS[skill.slug] ? [CONSUMERS[skill.slug]] : []),
    ...processes.filter((x) => x.live?.content.steps.some((s) => s.type === "skill" && s.action === skill.slug)).map((x) => `Processo: ${x.live!.content.name}`),
    ...all.filter((s) => (s.live ?? s.latest).content.dependencies.includes(skill.slug)).map((s) => `Skill: ${s.latest.content.name} (dependência)`),
  ];
  const number = (versionId: string) => versions.find((v) => v.id === versionId)?.number;
  const button = (fn: (f: FormData) => Promise<void>, label: string, version?: string, primary = false) => (
    <form action={fn}>
      <input type="hidden" name="skill" value={id} />{version && <input type="hidden" name="version" value={version} />}
      <button className={primary ? buttonCls : ghostCls}>{label}</button>
    </form>
  );
  const area = (name: string, label: string, value: string, rows = 3) => (
    <Field label={label}><textarea className={inputCls} name={name} rows={rows} defaultValue={value} /></Field>
  );
  const input = (name: string, label: string, value: string | number, type = "text") => (
    <Field label={label}><input className={inputCls} name={name} type={type} defaultValue={value} required /></Field>
  );

  return (
    <>
      <PageHeader title={spec.name} hint={spec.purpose}><Link className={ghostCls} href="/skills">Voltar</Link></PageHeader>
      <Flash params={query} />
      <div className="space-y-4">
        <Card title="Situação">
          <p className="mb-2 text-sm">
            {skill.suspended_at ? <Badge tone="bad">Suspensa</Badge> : <Badge tone={live ? "good" : "warn"}>{live ? `Vigente: v${live.number}` : "Sem versão publicada"}</Badge>}
            {" "}Agente: {agentDef(spec.agent)?.label}. Autonomia: {AUTONOMY[spec.autonomy]}. Custo máximo: {spec.maxTokens} tokens. SLA: {spec.slaMinutes} min.
          </p>
          <p className="mb-3 text-sm text-stone-600">Usada por: {consumers.join("; ") || "nenhum fluxo automático; só execução manual nesta tela"}{consumers.length && !inUse ? " (Skill sem uso agora: sem versão vigente, suspensa, OFF ou com dependência fora do ar)" : ""}.</p>
          <div className="flex flex-wrap gap-2">
            {manage && (latest.status === "draft" || latest.status === "testing") && button(test, `Testar exemplos da v${latest.number}`, latest.id)}
            {manage && latest.status === "testing" && latest.test_result?.passed && button(submit, "Enviar para aprovação", latest.id, true)}
            {manage && latest.status === "awaiting_approval" && button(submit, "Renovar pedido de aprovação", latest.id)}
            {owner && latest.status === "awaiting_approval" && button(publish, `Aprovar e publicar v${latest.number}`, latest.id, true)}
            {owner && !skill.suspended_at && live && button(suspend, "Suspender")}
            {owner && skill.suspended_at && button(resume, "Retomar", undefined, true)}
          </div>
          {latest.test_result && (
            <ul className="mt-3 text-sm">
              {latest.test_result.cases.map((c) => (
                <li key={c.name}><Badge tone={c.ok ? "good" : "bad"}>{c.ok ? "passou" : "falhou"}</Badge> {c.name} ({EXAMPLE_KIND[c.kind as keyof typeof EXAMPLE_KIND]}: {c.detail})</li>
              ))}
            </ul>
          )}
        </Card>

        {manage && (
          <Card title={`Testar sem efeito externo ou executar (v${shown.number})`}>
            <form action={execute} className="space-y-2">
              <input type="hidden" name="skill" value={id} /><input type="hidden" name="version" value={shown.id} />
              {spec.inputs.map((f) => (
                <Field key={f.name} label={`${f.name}${f.required ? "" : " (opcional)"}${f.type === "list" ? ", um por linha" : ""}`}>
                  {f.options ? <select className={inputCls} name={`in_${f.name}`}>{f.options.map((o) => <option key={o}>{o}</option>)}</select>
                    : f.type === "boolean" ? <select className={inputCls} name={`in_${f.name}`}><option value="true">sim</option><option value="false">não</option></select>
                      : <textarea className={inputCls} name={`in_${f.name}`} rows={f.type === "list" ? 3 : 1} />}
                </Field>
              ))}
              <div className="flex flex-wrap gap-2">
                <button className={ghostCls} name="mode" value="test">Testar sem efeito</button>
                {shown.status === "published" && !skill.suspended_at && <button className={buttonCls} name="mode" value="real">Executar</button>}
              </div>
            </form>
          </Card>
        )}

        {manage && (
          <Card title="Editor">
            <details>
              <summary className="cursor-pointer text-sm">{editable ? `Editar o rascunho v${latest.number}` : `Criar a v${latest.number + 1} a partir da v${latest.number}`}</summary>
              <form action={save} className="mt-3 space-y-2">
                <input type="hidden" name="skill" value={id} />
                {input("name", "Nome", latest.content.name)}
                {input("purpose", "Propósito", latest.content.purpose)}
                {input("domain", "Categoria", latest.content.domain)}
                <Field label="Agente responsável"><select className={inputCls} name="agent" defaultValue={latest.content.agent}>
                  {AGENTS.map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}
                </select></Field>
                <Field label="Autonomia"><select className={inputCls} name="autonomy" defaultValue={latest.content.autonomy}>
                  {Object.entries(AUTONOMY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select></Field>
                {area("instructions", "Instruções de trabalho", latest.content.instructions, 5)}
                {area("knowledge", "Fonte de conhecimento", latest.content.knowledge)}
                {Object.entries(LISTS).map(([k, label]) => <div key={k}>{area(k, `${label} (um por linha)`, latest.content[k as keyof typeof LISTS].join("\n"))}</div>)}
                {input("escalation", "Quando chamar uma pessoa", latest.content.escalation)}
                {input("slaMinutes", "SLA (minutos)", latest.content.slaMinutes, "number")}
                {input("maxTokens", "Custo máximo (tokens)", latest.content.maxTokens, "number")}
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="evidenceRequired" defaultChecked={latest.content.evidenceRequired} /> Exigir evidência</label>
                {area("inputs", "Entradas (nome | texto, número, sim/não ou lista | obrigatório ou opcional | opções | oficial | registrar)", fieldsText(latest.content.inputs), 4)}
                {area("outputs", "Contrato de saída (mesmo formato)", fieldsText(latest.content.outputs), 4)}
                <fieldset className="text-sm"><legend>Ferramentas permitidas (só leituras do agente escolhido)</legend>
                  {SKILL_TOOLS.map((t) => (
                    <label key={t} className="mr-3 inline-flex items-center gap-1"><input type="checkbox" name="tools" value={t} defaultChecked={latest.content.tools.includes(t)} />{t}</label>
                  ))}
                </fieldset>
                {area("dependencies", "Dependências (identificador de outra Skill, um por linha)", latest.content.dependencies.join("\n"), 2)}
                {representable(latest.content, latest.content.examples) ? <ExampleFields spec={latest.content} />
                  : area("examples", "Exemplos e contraexemplos (lista JSON: há um caso que não cabe nos campos)", JSON.stringify(latest.content.examples, null, 2), 10)}
                <button className={buttonCls}>Salvar rascunho</button>
              </form>
            </details>
            <form action={clone} className="mt-3 flex flex-wrap items-end gap-2">
              <input type="hidden" name="skill" value={id} />
              <Field label="Identificador da cópia"><input className={inputCls} name="slug" pattern="[a-z0-9\-]{2,60}" defaultValue={`${skill.slug}-adaptada`.slice(0, 60)} required /></Field>
              <button className={ghostCls}>Clonar para adaptar</button>
            </form>
          </Card>
        )}

        <Card title="Versões">
          <ul className="space-y-2 text-sm">
            {versions.map((v) => (
              <li key={v.id}>
                <div className="flex flex-wrap items-center gap-2">
                  <Link className="underline" href={`/skills/${id}?v=${v.id}`}>v{v.number}</Link>
                  <Badge>{STATUS[v.status]}</Badge><span>{date(v.created_at)}</span>
                  <span>autor: {v.author_id ? authors.get(v.author_id) : "não informado"}</span>
                  {v.restored_from && <span>restaurada da v{v.restored_from}</span>}
                  {owner && v.status === "superseded" && v.published_at && button(rollback, "Voltar para esta", v.id)}
                </div>
                {live && v.id !== live.id && (
                  <details><summary className="cursor-pointer text-xs text-stone-600">Comparar com a vigente (v{live.number})</summary>
                    <p className="whitespace-pre-wrap break-words text-xs">
                      {diffText(specText(live.content), specText(v.content), "line").map((p, i) => p.op === "add" ? <ins key={i} className="bg-emerald-100 text-emerald-900">{p.text}</ins>
                        : p.op === "del" ? <del key={i} className="bg-red-100 text-red-900">{p.text}</del> : <span key={i}>{p.text}</span>)}
                    </p>
                  </details>
                )}
              </li>
            ))}
          </ul>
        </Card>

        <Card title={`Conteúdo da v${shown.number}`}><pre className="whitespace-pre-wrap break-words font-sans text-sm">{specText(spec)}</pre></Card>

        <Card title="Execuções">
          {!runs.data.length ? <p className="text-sm text-stone-600">Nenhuma execução ainda.</p> : (
            <Table head={["Quando", "Versão", "Tipo", "Resultado", "Modelo", "Tarefa"]}>
              {runs.data.map((r) => (
                <tr key={r.id}>
                  <td>{date(r.created_at)}</td><td>v{number(r.version_id)}</td><td>{r.dry_run ? "teste" : "real"}</td>
                  <td>{STATE_RUN[r.status]}{overdue(r.task_id, r.version_id) && <p><Badge tone="bad">{overdue(r.task_id, r.version_id)}</Badge></p>}{r.error && <p className="text-xs text-stone-600">{r.error}</p>}</td><td>{r.model ?? "nenhum"}</td>
                  <td>{r.task_id && <Link className="underline" href={`/agentes/${r.task_id}`}>ver</Link>}</td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      </div>
    </>
  );
}
