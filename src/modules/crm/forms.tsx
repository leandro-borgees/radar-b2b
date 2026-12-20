import { buttonCls, Field, inputCls } from "@/components/ui";
import { SIGNAL_LABEL } from "./types";
import { CHANNEL_LABEL, CHANNELS } from "./util";

export function CompanyFields({ c }: { c?: { name: string; document: string | null; domain: string | null; city: string | null; state: string | null; aliases: string[] } }) {
  return (
    <>
      <Field label="Nome"><input className={inputCls} name="name" defaultValue={c?.name} required /></Field>
      <Field label="CNPJ ou CPF"><input className={inputCls} name="document" inputMode="numeric" defaultValue={c?.document ?? ""} /></Field>
      <Field label="Domínio do site"><input className={inputCls} name="domain" defaultValue={c?.domain ?? ""} /></Field>
      <Field label="Cidade"><input className={inputCls} name="city" defaultValue={c?.city ?? ""} /></Field>
      <Field label="UF"><input className={inputCls} name="state" maxLength={2} defaultValue={c?.state ?? ""} /></Field>
      <Field label="Outros nomes (separe com ;)"><input className={inputCls} name="aliases" defaultValue={c?.aliases.join("; ")} /></Field>
    </>
  );
}
export function ContactFields({ c }: { c?: { name: string; job_title: string | null; email: string | null; phone: string | null; source: string } }) {
  return (
    <>
      <Field label="Nome"><input className={inputCls} name="name" defaultValue={c?.name} required /></Field>
      <Field label="Cargo"><input className={inputCls} name="job_title" defaultValue={c?.job_title ?? ""} /></Field>
      <Field label="E-mail"><input className={inputCls} name="email" type="email" defaultValue={c?.email ?? ""} /></Field>
      <Field label="Telefone com DDD"><input className={inputCls} name="phone" type="tel" defaultValue={c?.phone ?? ""} /></Field>
      <Field label="Origem do contato"><input className={inputCls} name="source" defaultValue={c?.source} required /></Field>
    </>
  );
}
export function OpportunityForm({ action, companyId, contacts = [] }:
  { action: (f: FormData) => Promise<void>; companyId?: string; contacts?: { id: string; name: string }[] }) {
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-2">
      {companyId && <input type="hidden" name="company_id" value={companyId} />}
      <Field label="Título"><input className={inputCls} name="title" required /></Field>
      <Field label="Contato"><select className={inputCls} name="contact_id"><option value="">Sem contato definido</option>
        {contacts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
      <Field label="Sinal"><select className={inputCls} name="signal">
        {Object.entries(SIGNAL_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
      <Field label="Qualidade do sinal"><select className={inputCls} name="signal_quality" defaultValue="medium">
        <option value="low">Baixa</option><option value="medium">Média</option><option value="high">Alta</option></select></Field>
      <Field label="Por que é uma oportunidade"><input className={inputCls} name="signal_reason" required /></Field>
      <Field label="Primeira origem"><select className={inputCls} name="channel" defaultValue="manual">
        {CHANNELS.map((c) => <option key={c} value={c}>{CHANNEL_LABEL[c]}</option>)}</select></Field>
      <Field label="Entrega desejada"><input className={inputCls} type="date" name="desired_delivery" /></Field>
      <Field label="Abordar até"><input className={inputCls} type="date" name="approach_by" /></Field>
      <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" name="inbound" /> O próprio cliente nos procurou</label>
      <button className={buttonCls + " sm:col-span-2"}>Criar oportunidade</button>
    </form>
  );
}
