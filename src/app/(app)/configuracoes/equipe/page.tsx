import { Badge, buttonCls, Card, Empty, Field, Flash, ghostCls, inputCls, PageHeader, Table } from "@/components/ui";
import { requireContext } from "@/lib/auth";
import { date } from "@/lib/format";
import { ROLE_LABEL, type Role } from "@/lib/roles";
import { workspaceMembers } from "@/modules/crm/server";
import { inviteState } from "@/modules/crm/util";
import { Back } from "../back";
import { revokeInvite, revokeMember, savePartner } from "./actions";
import { InviteForm } from "./InviteForm";

const STATE = { pending: "Pendente", accepted: "Aceito", expired: "Expirado", revoked: "Revogado" };

export default async function Page({ searchParams }: { searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { supabase, workspace, role, user } = await requireContext(["owner", "commercial_manager"]);
  const owner = role === "owner";
  const [members, partners, invites] = await Promise.all([
    workspaceMembers(workspace.id),
    supabase.from("partners").select("id,name,notes").eq("workspace_id", workspace.id).order("name"),
    owner ? supabase.from("invites").select("id,email,role,expires_at,accepted_at,revoked_at").eq("workspace_id", workspace.id).order("created_at", { ascending: false }).limit(50) : null,
  ]);
  return (
    <>
      <PageHeader title="Equipe e parceiros"><Back /></PageHeader>
      <Flash params={await searchParams} />
      <Table head={["Pessoa", "Papel", "Situação", ""]}>
        {members.map((m) => (
          <tr key={m.id}>
            <td className="break-all">{m.email}</td>
            <td>{ROLE_LABEL[m.role]}{m.partnerId && ` · ${partners.data?.find((p) => p.id === m.partnerId)?.name}`}</td>
            <td><Badge tone={m.revokedAt ? "bad" : "good"}>{m.revokedAt ? "Revogado" : "Ativo"}</Badge></td>
            <td>{owner && !m.revokedAt && m.userId !== user.id && (
              <details><summary className="cursor-pointer text-sm">Revogar</summary>
                <form action={revokeMember}><input type="hidden" name="id" value={m.id} /><button className={ghostCls}>Confirmar revogação</button></form>
              </details>)}</td>
          </tr>
        ))}
      </Table>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        {owner ? (
          <>
            <Card title="Novo convite"><InviteForm partners={partners.data ?? []} /></Card>
            <Card title="Convites">
              {!invites?.data?.length ? <Empty>Nenhum convite.</Empty> : (
                <ul className="space-y-2 text-sm">{invites.data.map((i) => {
                  const s = inviteState(i);
                  return (
                    <li key={i.id} className="flex flex-wrap items-center gap-2">
                      <span className="break-all">{i.email}</span><span className="text-stone-600">{ROLE_LABEL[i.role as Role]} · até {date(i.expires_at, workspace.timezone)}</span>
                      <Badge>{STATE[s]}</Badge>
                      {s === "pending" && <form action={revokeInvite}><input type="hidden" name="id" value={i.id} /><button className={ghostCls}>Revogar</button></form>}
                    </li>);
                })}</ul>
              )}
            </Card>
          </>
        ) : <Card><p className="text-sm">Somente o proprietário convida e revoga acessos.</p></Card>}
        <Card title="Parceiros fabricantes">
          {!partners.data?.length && <Empty>Nenhum parceiro cadastrado.</Empty>}
          {[...(partners.data ?? []), null].map((p) => (
            <form key={p?.id ?? "novo"} action={savePartner} className="mt-3 grid gap-2 border-t border-stone-100 pt-3">
              {p && <input type="hidden" name="id" value={p.id} />}
              <Field label={p ? "Parceiro" : "Novo parceiro"}><input className={inputCls} name="name" defaultValue={p?.name} required /></Field>
              <Field label="Observações"><input className={inputCls} name="notes" defaultValue={p?.notes ?? ""} /></Field>
              <button className={p ? ghostCls : buttonCls}>{p ? "Salvar" : "Cadastrar"}</button>
            </form>
          ))}
        </Card>
      </div>
    </>
  );
}
