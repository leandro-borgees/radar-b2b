"use client";
import { useActionState } from "react";
import { buttonCls, Card, Field, inputCls } from "@/components/ui";
import { date } from "@/lib/format";
import { FACT_LABEL, FACT_LEVELS } from "@/modules/intel/rules";
import type { FoundItem } from "@/modules/signals/ai-search";
import { KIND_LABEL, KINDS } from "@/modules/signals/signal";
import { addSignal } from "./actions";
import { readWithAi, saveFound, searchSmart } from "./ai-actions";

const Problem = ({ text }: { text: string }) =>
  <p role="alert" className="mt-3 rounded-md bg-amber-50 p-3 text-sm text-amber-900">{text}</p>;

export function SmartSearch() {
  const [state, action, pending] = useActionState(searchSmart, { query: "" });
  const [saved, save, saving] = useActionState(saveFound, {});
  const result = state.result;
  return (
    <Card title="Busca inteligente">
      <form action={action} className="flex flex-wrap items-end gap-3">
        <div className="min-w-64 flex-1">
          <Field label="O que você procura?">
            <input className={inputCls} name="query" required minLength={5} maxLength={500} defaultValue={state.query}
              placeholder="inaugurações na zona leste nos próximos 60 dias" />
          </Field>
        </div>
        <button className={buttonCls} disabled={pending}>{pending ? "Pesquisando…" : "Pesquisar"}</button>
      </form>
      {pending && <p role="status" className="mt-2 text-sm text-stone-600">Pode levar alguns minutos.</p>}
      {result && "error" in result && <Problem text={result.error} />}
      {result && "items" in result && (
        <div className="mt-3">
          {result.notice && <p className="mb-2 text-sm text-stone-600">{result.notice}</p>}
          {!result.items.length ? <p className="text-sm text-stone-600">Nada encontrado.</p> : (
            <form action={save}>
              <ul className="space-y-2">
                {result.items.map((c: FoundItem, i) => (
                  <li key={`${i}-${c.sourceUrl}`} className="rounded-md border border-stone-200 p-3">
                    <label className="flex gap-3 text-sm">
                      <input type="checkbox" name="pick" value={JSON.stringify(c)} />
                      <span>
                        <span className="block font-medium">{c.companyName}{c.inCrm ? " (já cadastrada ou parecida)" : " (nova)"}</span>
                        <span className="block">{c.description}</span>
                        <span className="block text-stone-600">
                          {KIND_LABEL[c.kind]} · {c.occursOn ? date(c.occursOn) : "sem data"} · {c.city || "cidade não informada"}
                        </span>
                        {c.evidence && <span className="block whitespace-pre-line text-stone-600">{c.evidence}</span>}
                        {c.publishedOn && <span className="block text-stone-600">Página datada de {date(c.publishedOn)}</span>}
                      </span>
                    </label>
                    {c.sourceUrl && <a className="ml-7 text-sm underline" href={c.sourceUrl} target="_blank" rel="noreferrer">{c.sourceName}</a>}
                  </li>
                ))}
              </ul>
              <p className="my-2 text-sm text-stone-600">Confira a fonte antes de salvar: a IA pode errar.</p>
              <button className={buttonCls} disabled={saving}>Salvar marcados</button>
              {saved.error && <Problem text={saved.error} />}
              {saved.ok && <p role="status" className="mt-2 text-sm text-emerald-900">{saved.ok}</p>}
            </form>
          )}
        </div>
      )}
    </Card>
  );
}

export function NewSignal() {
  const [state, action, pending] = useActionState(readWithAi, { run: 0, input: "" });
  const result = state.result;
  const draft = result && "draft" in result ? result.draft : null;
  return (
    <div className="space-y-4">
      <Card title="Pesquisar a partir de um link ou texto">
        <form action={action} className="grid gap-3">
          <Field label="Link ou texto de uma notícia ou convite">
            <textarea className={inputCls} name="input" required rows={3} defaultValue={state.input} />
          </Field>
          <button className={buttonCls + " justify-self-start"} disabled={pending}>{pending ? "Lendo…" : "Ler com IA"}</button>
        </form>
        {result && "error" in result && <Problem text={result.error} />}
        {result && "draft" in result && (
          <p role="status" className="mt-3 text-sm text-emerald-900">
            Formulário abaixo preenchido. Revise antes de registrar. {result.notice}
          </p>
        )}
      </Card>
      <Card title="Novo sinal">
        {/* A chave recria os campos a cada leitura, para valerem os novos valores. */}
        <form key={state.run} action={addSignal} className="grid gap-3 sm:grid-cols-2">
          <Field label="Tipo">
            <select className={inputCls} name="kind" required defaultValue={draft?.kind ?? ""}>
              <option value="" disabled>Escolha</option>
              {KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
            </select>
          </Field>
          <Field label="Empresa"><input className={inputCls} name="companyName" required minLength={2} maxLength={200} defaultValue={draft?.companyName} /></Field>
          <div className="sm:col-span-2">
            <Field label="Descrição"><textarea className={inputCls} name="description" required minLength={3} maxLength={1000} rows={2} defaultValue={draft?.description} /></Field>
          </div>
          <Field label="Data do fato"><input className={inputCls} type="date" name="occursOn" defaultValue={draft?.occursOn ?? ""} /></Field>
          <Field label="Cidade"><input className={inputCls} name="city" maxLength={80} defaultValue={draft?.city ?? ""} /></Field>
          <Field label="Fonte"><input className={inputCls} name="sourceName" maxLength={120} placeholder="Cadastro manual" defaultValue={draft?.sourceName} /></Field>
          <Field label="Link da fonte"><input className={inputCls} type="url" name="sourceUrl" defaultValue={draft?.sourceUrl ?? ""} /></Field>
          <div className="sm:col-span-2">
            <Field label="Evidência"><textarea className={inputCls} name="evidence" maxLength={2000} rows={2} defaultValue={draft?.evidence ?? ""} /></Field>
          </div>
          <Field label="Nota de 0 a 100 (opcional)"><input className={inputCls} type="number" name="score" min={0} max={100} /></Field>
          <Field label="Natureza">
            <select className={inputCls} name="factLevel" defaultValue="hypothesis">
              {FACT_LEVELS.map((f) => <option key={f} value={f}>{FACT_LABEL[f]}</option>)}
            </select>
          </Field>
          <Field label="Data de publicação"><input className={inputCls} type="date" name="publishedOn" /></Field>
          <Field label="CNPJ (se conhecido)"><input className={inputCls} name="companyDocument" maxLength={20} inputMode="numeric" /></Field>
          <Field label="Site da empresa (se conhecido)"><input className={inputCls} name="companyDomain" maxLength={200} /></Field>
          <button className={buttonCls + " self-end"}>Registrar sinal</button>
        </form>
      </Card>
    </div>
  );
}
