import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Pagination } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { orIlike, PAGE_SIZE, pageNumber, searchTerm } from "@/modules/crm/util";
import { uploadFile } from "../../reativacao/importar/actions";
import { Back } from "../back";
import { endException, grantException, saveProtected, setProtectedActive, setWalletBlock } from "./actions";

type Account = { id: string; company_name: string; document: string | null; domain: string | null; aliases: string[]; rules: string | null; partner_id: string | null; active: boolean };

function AccountForm({ a, partners }: { a?: Account; partners: { id: string; name: string }[] }) {
  return (
    <form action={saveProtected} className="mt-2 grid gap-3 sm:grid-cols-2">
      {a && <input type="hidden" name="id" value={a.id} />}
      <Field label="Nome da conta"><input className={inputCls} name="company_name" defaultValue={a?.company_name} required /></Field>
      <Field label="CNPJ ou CPF"><input className={inputCls} name="document" defaultValue={a?.document ?? ""} /></Field>
      <Field label="Domínio"><input className={inputCls} name="domain" defaultValue={a?.domain ?? ""} /></Field>
      <Field label="Outros nomes (separe com ;)"><input className={inputCls} name="aliases" defaultValue={a?.aliases.join("; ")} /></Field>
      <Field label="Parceiro dono da carteira"><select className={inputCls} name="partner_id" defaultValue={a?.partner_id ?? (a ? "" : partners[0]?.id)}>
        <option value="">Nenhum</option>{partners.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
      <Field label="Regras"><textarea className={inputCls} name="rules" defaultValue={a?.rules ?? ""} /></Field>
      <button className={buttonCls + " sm:col-span-2"}>{a ? "Salvar" : "Proteger conta"}</button>
    </form>
  );
}

// Vale também para as ações desta tela, que podem demorar.
export const maxDuration = 300;

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { supabase, workspace, role } = await requireContext(["owner", "commercial_manager"]);
  const sp = await searchParams;
  const page = pageNumber(sp.p), term = searchTerm(sp.q), companyTerm = searchTerm(sp.empresa);
  let query = supabase.from("protected_accounts").select("id,company_name,document,domain,aliases,rules,partner_id,active")
    .eq("workspace_id", workspace.id).order("company_name").order("id").range((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  if (term) query = query.or(orIlike(["company_name", "document", "domain"], term));
  const [accounts, partners, exceptions, companies] = await Promise.all([
    query,
    supabase.from("partners").select("id,name").eq("workspace_id", workspace.id).order("name"),
    supabase.from("protection_exceptions").select("id,justification,expires_at,companies(name)").eq("workspace_id", workspace.id)
      .gt("expires_at", new Date().toISOString()).order("expires_at").limit(100),
    companyTerm ? supabase.from("companies").select("id,name").eq("workspace_id", workspace.id).ilike("name", `%${companyTerm}%`).order("name").limit(20) : null,
  ]);
  // Sem a migração 0028 a consulta falha e o bloqueio está desligado.
  const setting = await supabase.from("wallet_settings").select("block_enabled").eq("workspace_id", workspace.id).maybeSingle();
  const blocking = setting.data?.block_enabled === true;
  const rows = ((accounts.data ?? []) as Account[]).slice(0, PAGE_SIZE);
  return (
    <>
      <PageHeader title="Carteira protegida" hint={blocking ? "Bloqueio ligado: contas desta lista não entram em prospecção" : "Bloqueio desligado: esta lista serve só para consulta"}><Back /></PageHeader>
      <Flash params={sp} />
      {role === "owner" && (
        <div className="mb-4">
          <Card title="Bloqueio da carteira">
            {setting.error ? <p className="text-sm">Desligado. Para poder ligar, aplique a migração 0028.</p> : (
              <form action={setWalletBlock} className="flex flex-wrap items-center gap-3 text-sm">
                <input type="hidden" name="enabled" value={blocking ? "0" : "1"} />
                <p className="min-w-0">{blocking ? "Ligado. Desligar não tira da triagem o que já foi para lá."
                  : "Desligado. Ao ligar, oportunidades em andamento dessas contas vão para a triagem e as sequências delas param."}</p>
                <button className={ghostCls}>{blocking ? "Desligar bloqueio" : "Ligar bloqueio"}</button>
              </form>
            )}
          </Card>
        </div>
      )}
      <div className="mb-4">
        <Card title="Importar carteira por planilha">
          <form action={uploadFile} className="grid gap-3 md:grid-cols-3 md:items-end">
            <input type="hidden" name="kind" value="protected" />
            <Field label="Parceiro dono da carteira"><select className={inputCls} name="partner_id" defaultValue={partners.data?.[0]?.id ?? ""}>
              <option value="">Nenhum</option>{(partners.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
            <Field label="Arquivo CSV ou XLSX (até 2000 linhas)"><input type="file" name="file" accept=".csv,.xlsx,text/csv" required className={inputCls} /></Field>
            <button className={buttonCls}>Ver prévia</button>
          </form>
          <p className="mt-2 text-sm text-stone-600">
            <a className="underline" href="/configuracoes/carteira/modelo?tipo=protected" download>Baixar modelo CSV</a>. Informe CNPJ e domínio sempre que puder
            (CNPJ formatado como texto): o bloqueio por nome exige grafia idêntica.
          </p>
        </Card>
      </div>
      <form className="mb-4 flex gap-2">
        <input className={inputCls + " sm:max-w-xs"} name="q" defaultValue={sp.q} placeholder="Nome, documento ou domínio" aria-label="Buscar conta" />
        <button className={ghostCls}>Buscar</button>
      </form>
      {accounts.error ? <Empty>Não foi possível carregar a carteira.</Empty> : !rows.length ? <Empty>Nenhuma conta protegida encontrada.</Empty> : (
        <ul className="space-y-2">{rows.map((a) => (
          <li key={a.id} className="rounded-lg border border-stone-200 bg-white p-3 text-sm">
            <p className="font-medium">{a.company_name} <Badge tone={a.active ? "warn" : "neutral"}>{a.active ? "Ativa" : "Inativa"}</Badge></p>
            <p className="text-stone-600">{[a.document, a.domain, a.aliases.join(", ")].filter(Boolean).join(" · ")}</p>
            <details><summary className="cursor-pointer">Editar</summary>
              <AccountForm a={a} partners={partners.data ?? []} />
              <form action={setProtectedActive} className="mt-2"><input type="hidden" name="id" value={a.id} /><input type="hidden" name="active" value={a.active ? "0" : "1"} />
                <button className={ghostCls}>{a.active ? "Desativar proteção" : "Reativar proteção"}</button></form>
            </details>
          </li>))}</ul>
      )}
      <Pagination page={page} hasNext={(accounts.data?.length ?? 0) > PAGE_SIZE} base={`/configuracoes/carteira?${new URLSearchParams({ q: sp.q ?? "" })}`} />
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card title="Nova conta protegida"><AccountForm partners={partners.data ?? []} /></Card>
        <Card title="Exceção com justificativa">
          <form className="flex gap-2">
            <input className={inputCls} name="empresa" defaultValue={sp.empresa} placeholder="Nome da empresa cadastrada" aria-label="Empresa" required />
            <button className={ghostCls}>Localizar</button>
          </form>
          {companies && (!companies.data?.length ? <p className="mt-2 text-sm">Nenhuma empresa encontrada.</p> : (
            <form action={grantException} className="mt-3 grid gap-3">
              <Field label="Empresa"><select className={inputCls} name="company_id">{companies.data.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
              <Field label="Justificativa"><textarea className={inputCls} name="justification" minLength={10} required /></Field>
              <Field label="Validade em dias"><input className={inputCls} type="number" name="days" min={1} max={365} defaultValue={30} /></Field>
              <button className={buttonCls}>Registrar exceção</button>
            </form>
          ))}
          <h3 className="mt-4 text-sm font-medium">Exceções vigentes</h3>
          {!exceptions.data?.length ? <p className="text-sm text-stone-600">Nenhuma.</p> : (
            <ul className="space-y-2 text-sm">{exceptions.data.map((e) => (
              <li key={e.id} className="border-t border-stone-100 pt-2">
                <p><strong>{(e.companies as unknown as { name: string } | null)?.name}</strong> até {date(e.expires_at, workspace.timezone)}</p>
                <p className="text-stone-600">{e.justification}</p>
                <form action={endException}><input type="hidden" name="id" value={e.id} /><button className={ghostCls}>Encerrar agora</button></form>
              </li>))}</ul>
          )}
        </Card>
      </div>
    </>
  );
}
