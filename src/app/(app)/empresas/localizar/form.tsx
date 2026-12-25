"use client";
import Link from "next/link";
import { useActionState } from "react";
import { Badge, buttonCls, Card, Field, ghostCls, inputCls, Table } from "@/components/ui";
import { canRegister, formatCnpj } from "@/modules/prospecting/cnpj";
import type { Outcome } from "@/modules/prospecting/register";
import { ZONES } from "@/modules/prospecting/zones";
import { lookupList, registerSelected, searchProfile, type Results, type Saved } from "./actions";

const OUTCOME: Record<Outcome, string> = {
  created: "Cadastrada",
  completed: "Já existia: campos vazios completados",
  existing: "Já estava cadastrada",
  protected: "Conta protegida: fale com a gestão comercial",
  duplicate: "Há empresa com o mesmo nome sem CNPJ: confira o cadastro",
  unsupported: "CNPJ com letras ainda não pode ser cadastrado",
  error: "Falha ao cadastrar",
};
const Alert = ({ children }: { children: React.ReactNode }) =>
  <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-900">{children}</p>;

function Companies({ state, origin }: { state: Results; origin: "busca" | "lista" }) {
  const [saved, save, saving] = useActionState<Saved, FormData>(registerSelected, {});
  return (
    <>
      {state.error && <Alert>{state.error}</Alert>}
      {state.notes?.map((n) => <p key={n} className="text-sm text-amber-900">{n}</p>)}
      {!!state.companies?.length && (
        <form action={save} className="space-y-3">
          <input type="hidden" name="origin" value={origin} />
          <Table head={["", "Razão social", "CNPJ", "CNAE principal", "Local", "Porte", "Situação"]}>
            {state.companies.map((c) => (
              <tr key={c.cnpj}>
                <td><input type="checkbox" name="cnpj" value={c.cnpj} disabled={!canRegister(c.cnpj)} aria-label={`Selecionar ${c.name}`} /></td>
                <td>{c.name}{c.tradeName && <span className="block text-xs text-stone-600">{c.tradeName}</span>}</td>
                <td className="whitespace-nowrap">{formatCnpj(c.cnpj)}</td>
                <td>{c.cnae}{c.cnaeLabel && <span className="block text-xs text-stone-600">{c.cnaeLabel}</span>}</td>
                <td>{[c.city, c.state].filter(Boolean).join("/")}{(c.zone || c.district) && <span className="block text-xs text-stone-600">{[c.zone && ZONES[c.zone], c.district].filter(Boolean).join(" · ")}</span>}</td>
                <td>{c.size}</td>
                <td><Badge tone={c.status === "ATIVA" ? "good" : "warn"}>{c.status ?? "?"}</Badge></td>
              </tr>
            ))}
          </Table>
          <button className={buttonCls} disabled={saving}>{saving ? "Cadastrando..." : "Cadastrar marcadas"}</button>
          <p className="text-xs text-stone-600">Marque até 30 por vez.</p>
        </form>
      )}
      {saved.error && <Alert>{saved.error}</Alert>}
      {saved.results && (
        <ul role="status" className="space-y-1 text-sm">
          {saved.results.map((r) => (
            <li key={r.cnpj}>
              {r.id ? <Link className="underline" href={`/empresas/${r.id}`}>{r.name}</Link> : r.name}: {OUTCOME[r.outcome]}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function SearchForm() {
  const [state, run, pending] = useActionState<Results, FormData>(searchProfile, {});
  const q = state.query;
  const repeat = q && (
    <>
      <input type="hidden" name="uf" value={q.uf} />
      <input type="hidden" name="cnae" value={q.cnae} />
      <input type="hidden" name="city" value={q.city} />
      <input type="hidden" name="zone" value={q.zone} />
      {q.secondary && <input type="hidden" name="secondary" value="on" />}
    </>
  );
  return (
    <Card title="Buscar por atividade e local">
      <div className="space-y-3">
        <form action={run} className="grid gap-3 md:grid-cols-3">
          <Field label="CNAE (7 dígitos)"><input className={inputCls} name="cnae" required placeholder="8230-0/01" defaultValue={q?.cnae} /></Field>
          <Field label="UF"><input className={inputCls} name="uf" required maxLength={2} defaultValue={q?.uf ?? "SP"} /></Field>
          <Field label="Cidade (opcional)"><input className={inputCls} name="city" defaultValue={q?.city ?? "São Paulo"} /></Field>
          <Field label="Zona (só capital)">
            <select key={q?.zone ?? "leste"} className={inputCls} name="zone" defaultValue={q?.zone ?? "leste"}>
              <option value="">Todas (leste primeiro)</option>
              {Object.entries(ZONES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </Field>
          <label className="flex gap-2 text-sm md:col-span-3">
            <input type="checkbox" name="secondary" defaultChecked={q?.secondary} /> Incluir quem tem o CNAE como atividade secundária
          </label>
          <div><button className={ghostCls} disabled={pending}>{pending ? "Buscando (pode levar 1 minuto)..." : "Buscar"}</button></div>
        </form>
        {state.job && (
          <form action={run} className="space-y-2">
            {repeat}
            <input type="hidden" name="job" value={state.job} />
            <p role="status" className="text-sm">A busca é ampla e ainda está na fila da fonte.</p>
            <button className={ghostCls} disabled={pending}>Ver resultado</button>
          </form>
        )}
        <Companies key={state.companies?.[0]?.cnpj ?? "vazio"} state={state} origin="busca" />
        {state.cursor && (
          <form action={run}>
            {repeat}
            <input type="hidden" name="cursor" value={state.cursor} />
            <button className={ghostCls} disabled={pending}>Próxima página</button>
          </form>
        )}
      </div>
    </Card>
  );
}

export function ListForm({ max }: { max: number }) {
  const [state, run, pending] = useActionState<Results, FormData>(lookupList, {});
  return (
    <Card title="Consultar uma lista de CNPJs">
      <div className="space-y-3">
        <form action={run} className="space-y-3">
          <Field label={`Um CNPJ por linha (até ${max})`}>
            <textarea className={inputCls} name="cnpjs" rows={5} required />
          </Field>
          <button className={ghostCls} disabled={pending}>{pending ? "Consultando..." : "Consultar"}</button>
        </form>
        <Companies key={state.companies?.[0]?.cnpj ?? "vazio"} state={state} origin="lista" />
      </div>
    </Card>
  );
}
