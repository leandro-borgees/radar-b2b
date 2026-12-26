import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, buttonCls, Card, Field, Flash, ghostCls, inputCls, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { COMMERCIAL } from "@/lib/roles";
import {
  CONTACT_COLUMNS, DEPARTMENT_LABEL, effectiveKind, effectiveStatus, KIND_LABEL, STATUS_LABEL, type Contact,
} from "@/modules/contacts/classify";
import { withLastSeen } from "@/modules/contacts/find";
import { VERDICTS } from "@/modules/contacts/review";
import { isSuppressed, type Channel } from "@/modules/contacts/suppression";
import { ContactFields } from "@/modules/crm/forms";
import { uuid } from "@/modules/crm/schemas";
import { PERMISSION_LABEL, type Permission } from "@/modules/crm/util";
import { review, setPermission, suppressChannel, updateContact } from "../../actions";

export default async function Page({ params, searchParams }:
  { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { supabase, workspace } = await requireContext(COMMERCIAL);
  const id = uuid.safeParse((await params).id);
  if (!id.success) notFound();
  const { data } = await supabase.from("contacts").select(CONTACT_COLUMNS)
    .eq("workspace_id", workspace.id).eq("id", id.data).maybeSingle();
  if (!data) notFound();
  const row = data as unknown as Contact;
  const { data: evidence } = await supabase.from("contact_evidence")
    .select("id,contact_id,field,value,source_url,method,confidence,observed_at")
    .eq("workspace_id", workspace.id).eq("contact_id", row.id).order("observed_at", { ascending: false }).limit(50);
  const [c] = withLastSeen([row], evidence ?? []);
  const { data: opportunities } = await supabase.from("opportunities").select("id,title")
    .eq("workspace_id", workspace.id).eq("contact_id", row.id).order("created_at", { ascending: false }).limit(20);
  const channels: { key: Channel; label: string; value: string | null }[] = [
    { key: "email", label: "E-mail", value: c.email }, { key: "phone", label: "Ligação", value: c.phone },
    { key: "whatsapp", label: "WhatsApp", value: c.phone },
  ];
  const available = await Promise.all(channels.filter((x) => x.value)
    .map(async (x) => ({ ...x, suppressed: await isSuppressed(supabase, workspace.id, x.key, x.value!) })));
  return (
    <>
      <PageHeader title={c.name}>
        <Link className={ghostCls} href={c.company_id ? `/empresas/${c.company_id}` : "/empresas/contatos"}>Voltar</Link>
      </PageHeader>
      <Flash params={await searchParams} />
      <div className="mb-4 flex flex-wrap gap-2 text-sm">
        <Badge>{KIND_LABEL[effectiveKind(c)]}</Badge>
        <Badge>{STATUS_LABEL[effectiveStatus(c, c.lastSeen)]}</Badge>
        <Badge>Departamento: {c.department ? DEPARTMENT_LABEL[c.department] : "não informado"}</Badge>
        <Badge>{c.validation_level === "human" ? "Revisado por pessoa" : c.validation_level === "technical" ? "Só validação técnica" : "Sem validação"}</Badge>
        <Badge>Confiança: {c.confidence ?? "não informada"}</Badge>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Permissão de WhatsApp">
          <p className="mb-3 text-sm">Atual: <strong>{PERMISSION_LABEL[c.whatsapp_permission as Permission]}</strong>
            {c.permission_at && ` · ${date(c.permission_at, workspace.timezone)} · origem: ${c.permission_source}`}</p>
          <form action={setPermission} className="grid gap-3">
            <input type="hidden" name="id" value={c.id} />
            <Field label="Nova situação"><select className={inputCls} name="permission" defaultValue={c.whatsapp_permission}>
              {Object.entries(PERMISSION_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
            <Field label="Origem (como e onde a pessoa autorizou ou pediu para sair)"><input className={inputCls} name="permission_source" required /></Field>
            <button className={buttonCls}>Registrar</button>
          </form>
        </Card>
        <Card title="Dados do contato">
          <form action={updateContact} className="grid gap-3">
            <input type="hidden" name="id" value={c.id} /><ContactFields c={c} />
            <button className={buttonCls}>Salvar</button>
          </form>
        </Card>
        <Card title="Revisão">
          <p className="mb-3 text-sm">Só confirme depois de verificar que o contato é desta empresa.</p>
          <form action={review} className="flex flex-wrap gap-2">
            <input type="hidden" name="id" value={c.id} />
            {Object.entries(VERDICTS).map(([k, l]) => <button key={k} className={ghostCls} name="verdict" value={k}>{l}</button>)}
          </form>
        </Card>
        <Card title="Supressão por canal">
          {!available.length ? <p className="text-sm">Sem e-mail nem telefone.</p> : (
            <>
              <ul className="mb-3 space-y-1 text-sm">{available.map((x) => (
                <li key={x.key}>{x.label}: {x.suppressed ? <Badge tone="bad">Não abordar</Badge> : "sem supressão registrada"}</li>))}</ul>
              <form action={suppressChannel} className="grid gap-3">
                <input type="hidden" name="id" value={c.id} />
                <Field label="Canal a suprimir (não pode ser desfeito)"><select className={inputCls} name="channel">
                  {available.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select></Field>
                <Field label="Motivo"><input className={inputCls} name="reason" required /></Field>
                <button className={ghostCls}>Suprimir</button>
              </form>
            </>
          )}
        </Card>
        <Card title="Evidências">
          {!evidence?.length ? <p className="text-sm text-stone-600">Sem evidência registrada (origem: {c.source}).</p> : (
            <ul className="space-y-2 text-sm">{evidence.map((e) => (
              <li key={e.id} className="break-all">
                <strong>{e.value}</strong> · {e.method} · confiança {e.confidence ?? "não informada"} · {date(e.observed_at, workspace.timezone)}
                {e.source_url && /^https?:\/\//i.test(e.source_url) && <> · <a className="underline" href={e.source_url} target="_blank" rel="noreferrer">fonte</a></>}
              </li>))}
            </ul>
          )}
        </Card>
      </div>
      <div className="mt-4">
        <Card title="Oportunidades deste contato">
          {!opportunities?.length ? <p className="text-sm text-stone-600">Nenhuma oportunidade ligada.</p> : (
            <ul className="space-y-1 text-sm">{opportunities.map((o) => <li key={o.id}><Link className="inline-block py-1 underline" href={`/funil/${o.id}`}>{o.title}</Link></li>)}</ul>
          )}
        </Card>
      </div>
    </>
  );
}
