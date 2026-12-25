import { ghostCls } from "@/components/ui";
import { channelBlock, contactBlock, type Purpose, type Suppression } from "@/modules/cadence/eligibility";
import { discardContact, openWhatsAppLink, optOutContact } from "./actions";
import { CopyButton } from "./copy-button";

type Contact = { id: string; name?: string | null; email: string | null; phone: string | null; whatsapp_permission: string; status?: string | null };

/** Só oferece o canal permitido; o motivo do bloqueio aparece escrito. */
export function ContactLinks({ contact, suppressions, purpose, text, opportunityId, back, discard }: {
  contact: Contact; suppressions: Suppression[]; purpose: Purpose; text: string; opportunityId: string; back: string; discard?: boolean;
}) {
  const blocked = contactBlock(contact, suppressions);
  if (blocked) return <p className="text-sm text-amber-900">{blocked}: nenhum canal disponível.</p>;
  const call = channelBlock("call", contact, suppressions, purpose);
  const mail = channelBlock("email", contact, suppressions, purpose);
  const wa = channelBlock("whatsapp", contact, suppressions, purpose);
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      {contact.name && <span>{contact.name}</span>}
      {!call && <a className="underline" href={`tel:+${contact.phone}`}>Ligar +{contact.phone}</a>}
      {!mail && <a className="underline" href={`mailto:${contact.email}?subject=${encodeURIComponent("Brindes personalizados")}&body=${encodeURIComponent(text)}`}>{contact.email}</a>}
      {contact.phone && (
        <form action={openWhatsAppLink} className="flex items-center gap-1">
          <input type="hidden" name="id" value={opportunityId} /><input type="hidden" name="contact_id" value={contact.id} />
          <input type="hidden" name="text" value={text} /><input type="hidden" name="back" value={back} />
          <button className={ghostCls + " disabled:opacity-50"} disabled={!!wa}>WhatsApp</button>
          {wa && <span className="text-xs text-stone-600">{wa}</span>}
        </form>
      )}
      <CopyButton text={text} />
      {discard && (
        <form action={discardContact}>
          <input type="hidden" name="back" value={back} /><input type="hidden" name="contact_id" value={contact.id} />
          <button className="text-stone-500 underline">Contato errado</button>
        </form>
      )}
      <details>
        <summary className="cursor-pointer text-stone-500">Pediu descadastro?</summary>
        <form action={optOutContact} className="mt-1">
          <input type="hidden" name="back" value={back} /><input type="hidden" name="contact_id" value={contact.id} />
          <button className={ghostCls}>Confirmar descadastro em todos os canais</button>
        </form>
      </details>
    </div>
  );
}
