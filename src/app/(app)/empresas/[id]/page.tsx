import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import { ENRICHMENT_LABEL, loadProfile } from "@/modules/companies/profile";
import { DEPARTMENT_LABEL, effectiveKind, effectiveStatus, KIND_LABEL, STATUS_LABEL, usableStatus } from "@/modules/contacts/classify";
import { CompanyFields, ContactFields, OpportunityForm } from "@/modules/crm/forms";
import { uuid } from "@/modules/crm/schemas";
import { isProtected } from "@/modules/crm/service";
import { PERMISSION_LABEL, type Permission } from "@/modules/crm/util";
import { ZONES, type Zone } from "@/modules/prospecting/zones";
import {
  createContact, createDecisionMaker, enrichCompany, newOpportunity, refreshFromRegistry, revalidateCompany, updateCompany, updateProfile,
} from "../actions";

const or = (v: string | number | null) => v ?? "não informado";
const httpOnly = (u: string | null) => (u && /^https?:\/\//i.test(u) ? u : null);

export default async function Page({ params, searchParams }:
  { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { supabase, workspace, role } = await requireContext(COMMERCIAL);
  const id = uuid.safeParse((await params).id);
  if (!id.success) notFound();
  const [profile, { data: opps }] = await Promise.all([
    loadProfile(supabase, workspace.id, id.data, workspace.timezone),
    supabase.from("opportunities").select("id,title,funnel_stages(name)").eq("workspace_id", workspace.id).eq("company_id", id.data).order("created_at", { ascending: false }).limit(50),
  ]);
  if (!profile) notFound();
  const { company: c, contacts, events, signals, dossier } = profile;
  const protectedAccount = await isProtected(supabase, workspace.id, c.id);
  const locked = protectedAccount && role === "sales";
  const site = httpOnly(c.site_url) ?? (c.domain ? `https://${c.domain}/` : null);
  const facts: [string, string | number | null][] = [
    ["Nome fantasia", c.trade_name], ["CNPJ/CPF", c.document], ["CNAE", c.cnae], ["Segmento", c.segment], ["Domínio", c.domain],
    ["Cidade/UF", [c.city, c.state].filter(Boolean).join("/") || null], ["Bairro", c.neighborhood],
    ["Zona", c.zone && c.zone in ZONES ? ZONES[c.zone as Zone] : null], ["Porte", c.size_band], ["Unidades", c.units],
  ];
  return (
    <>
      <PageHeader title={c.name} hint={[c.city, c.state].filter(Boolean).join("/")}>
        {protectedAccount && <Badge tone="warn">Conta protegida: prospecção bloqueada</Badge>}
      </PageHeader>
      <Flash params={await searchParams} />
      {!locked && (
        <div className="mb-4 flex flex-wrap gap-2">
          <form action={enrichCompany}><input type="hidden" name="id" value={c.id} /><button className={buttonCls}>Buscar contatos no site</button></form>
          <form action={revalidateCompany}><input type="hidden" name="id" value={c.id} /><button className={ghostCls}>Validar tecnicamente</button></form>
          {c.document?.length === 14 && (
            <form action={refreshFromRegistry}><input type="hidden" name="id" value={c.id} /><button className={ghostCls}>Completar pela base do CNPJ</button></form>
          )}
        </div>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Perfil">
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
            {facts.map(([k, v]) => <div key={k} className="contents"><dt className="text-stone-600">{k}</dt><dd className="break-words">{or(v)}</dd></div>)}
            <dt className="text-stone-600">Site</dt>
            <dd className="break-all">{site ? <a className="underline" href={site} target="_blank" rel="noreferrer">{site}</a> : "não informado"}</dd>
            <dt className="text-stone-600">Enriquecimento</dt>
            <dd>{ENRICHMENT_LABEL[c.enrichment_status] ?? c.enrichment_status}{c.enriched_at && ` · ${date(c.enriched_at, workspace.timezone)}`}</dd>
          </dl>
        </Card>
        <Card title="Dossiê comercial">
          <div className="space-y-3 text-sm">
            <p>{dossier.context}</p>
            <div>
              <h3 className="font-medium">Sinais e eventos</h3>
              {!dossier.signals.length ? <p className="text-stone-600">Nenhum registrado.</p> : (
                <ul className="list-disc pl-5">{dossier.signals.map((s, i) => (
                  <li key={i}>{s.label}{s.date && ` · ${date(s.date)}`}{" "}
                    {httpOnly(s.url) && <a className="underline" href={s.url!} target="_blank" rel="noreferrer">fonte</a>}</li>))}
                </ul>
              )}
            </div>
            <div>
              <h3 className="font-medium">Produtos sugeridos do catálogo</h3>
              {!dossier.products.length ? <p className="text-stone-600">Nenhuma sugestão.</p> : (
                <ul className="list-disc pl-5">{dossier.products.map((p) => (
                  <li key={p.id}><Link className="underline" href={`/catalogo/${p.id}`}>{p.name}</Link> (mínimo {p.minQuantity}): {p.reason}</li>))}
                </ul>
              )}
            </div>
            <p><strong>Departamentos:</strong> {dossier.departments.map((d) => DEPARTMENT_LABEL[d]).join(", ")}
              {!dossier.departmentsFromSignals && " (padrão, sem sinal registrado)"}</p>
            <p><strong>Próximo passo:</strong> {dossier.nextStep}</p>
            <div>
              <h3 className="font-medium">Limitações dos dados</h3>
              <ul className="list-disc pl-5 text-stone-600">{dossier.limitations.map((l) => <li key={l}>{l}</li>)}</ul>
            </div>
          </div>
        </Card>
        <Card title="Memória comercial">
          <p className="text-sm">Linha do tempo, fatos com fonte, objeções e alertas de recompra.</p>
          <Link className="text-sm underline" href={`/empresas/${c.id}/memoria`}>Abrir memória da empresa</Link>
        </Card>
        <Card title="Contatos">
          {!contacts.length ? <Empty>Nenhum contato.</Empty> : (
            <ul className="space-y-3 text-sm">{contacts.map((p) => {
              const status = effectiveStatus(p, p.lastSeen);
              return (
                <li key={p.id}>
                  <div className="flex flex-wrap items-center gap-2">
                    <Link className="underline" href={`/empresas/contatos/${p.id}`}>{p.name}</Link>
                    <span className="text-stone-600">{p.job_title}</span>
                    <Badge>{KIND_LABEL[effectiveKind(p)]}</Badge>
                    <Badge tone={status === "validated" ? "good" : usableStatus(status) ? "neutral" : "bad"}>{STATUS_LABEL[status]}</Badge>
                    <Badge tone={p.whatsapp_permission === "opted_out" ? "bad" : "neutral"}>WhatsApp: {PERMISSION_LABEL[p.whatsapp_permission as Permission]}</Badge>
                  </div>
                  <p className="break-all text-stone-600">{[p.email, p.phone].filter(Boolean).join(" · ") || "sem e-mail nem telefone"}</p>
                </li>);
            })}</ul>
          )}
          <details className="mt-4"><summary className="cursor-pointer text-sm font-medium">Novo contato</summary>
            <form action={createContact} className="mt-3 grid gap-3">
              <input type="hidden" name="company_id" value={c.id} /><ContactFields />
              <button className={buttonCls}>Cadastrar contato</button>
            </form>
          </details>
          <details className="mt-3"><summary className="cursor-pointer text-sm font-medium">Registrar decisor com fonte</summary>
            <form action={createDecisionMaker} className="mt-3 grid gap-3">
              <input type="hidden" name="company_id" value={c.id} />
              <Field label="Nome e sobrenome"><input className={inputCls} name="name" required /></Field>
              <Field label="Cargo"><input className={inputCls} name="job_title" required /></Field>
              <Field label="Página que mostra o nome e o cargo"><input className={inputCls} name="source_url" type="url" required /></Field>
              <Field label="Departamento"><select className={inputCls} name="department"><option value="">Não informado</option>
                {Object.entries(DEPARTMENT_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
              <Field label="E-mail profissional (se publicado)"><input className={inputCls} name="email" type="email" /></Field>
              <Field label="Telefone profissional (se publicado)"><input className={inputCls} name="phone" type="tel" /></Field>
              <button className={buttonCls}>Registrar decisor</button>
            </form>
          </details>
        </Card>
        <Card title="Oportunidades">
          {!opps?.length ? <Empty>Nenhuma oportunidade.</Empty> : (
            <ul className="space-y-2 text-sm">{opps.map((o) => (
              <li key={o.id}><Link className="underline" href={`/funil/${o.id}`}>{o.title}</Link>{" "}
                <Badge>{(o.funnel_stages as unknown as { name: string } | null)?.name}</Badge></li>))}</ul>
          )}
          <details className="mt-4"><summary className="cursor-pointer text-sm font-medium">Nova oportunidade</summary>
            <div className="mt-3"><OpportunityForm action={newOpportunity} companyId={c.id} contacts={contacts} /></div>
          </details>
        </Card>
        <Card title="Histórico de eventos e sinais">
          {!events.length && !signals.length ? <Empty>Sem histórico.</Empty> : (
            <ul className="space-y-1 text-sm">
              {events.map((e, i) => <li key={`e${i}`}>{e.name} · {e.role} · {e.starts_on ? date(e.starts_on) : "data não informada"}</li>)}
              {signals.map((s, i) => <li key={`s${i}`}>{s.description}{s.occurs_on && ` · ${date(s.occurs_on)}`}</li>)}
            </ul>
          )}
        </Card>
        <Card title="Dados da empresa">
          {locked ? <p className="text-sm">Somente a gestão comercial altera contas protegidas.</p> : (
            <>
              <form action={updateCompany} className="grid gap-3">
                <input type="hidden" name="id" value={c.id} /><CompanyFields c={c} />
                <button className={buttonCls}>Salvar</button>
              </form>
              <details className="mt-4"><summary className="cursor-pointer text-sm font-medium">Dados complementares</summary>
                <form action={updateProfile} className="mt-3 grid gap-3">
                  <input type="hidden" name="id" value={c.id} />
                  <Field label="Nome fantasia"><input className={inputCls} name="trade_name" defaultValue={c.trade_name ?? ""} /></Field>
                  <Field label="Segmento"><input className={inputCls} name="segment" defaultValue={c.segment ?? ""} /></Field>
                  <Field label="CNAE (7 dígitos)"><input className={inputCls} name="cnae" defaultValue={c.cnae ?? ""} /></Field>
                  <Field label="Endereço do site"><input className={inputCls} name="site_url" type="url" defaultValue={c.site_url ?? ""} /></Field>
                  <Field label="Bairro"><input className={inputCls} name="neighborhood" defaultValue={c.neighborhood ?? ""} /></Field>
                  <Field label="Zona (capital de São Paulo)"><select className={inputCls} name="zone" defaultValue={c.zone ?? ""}>
                    <option value="">Não informada</option>{Object.entries(ZONES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
                  <Field label="Porte (quando verificado)"><input className={inputCls} name="size_band" defaultValue={c.size_band ?? ""} /></Field>
                  <Field label="Unidades"><input className={inputCls} name="units" inputMode="numeric" defaultValue={c.units ?? ""} /></Field>
                  <button className={buttonCls}>Salvar complementares</button>
                </form>
              </details>
            </>
          )}
        </Card>
      </div>
    </>
  );
}
