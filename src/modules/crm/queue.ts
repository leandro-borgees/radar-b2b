/** Ordem e filtros da fila de contato. Funções puras. */
export type QueueContact = { id: string; email: string | null; phone: string | null; whatsapp_permission: string };
export type QueueRow = {
  id: string; company_id: string; owner_id: string | null; next_action_at: string | null;
  companies: { name: string; city: string | null; state: string | null; domain: string | null; contacts: QueueContact[] };
  events: { id: string; name: string; starts_on: string | null; approach_text: string | null } | null;
};
export type Filter = { contact: "com" | "sem" | "todos"; owner: "todas" | "minhas" | "sem" };

/** Contato utilizável: descadastrado não conta. */
export const reachable = (r: QueueRow) =>
  r.companies.contacts.find((c) => c.whatsapp_permission !== "opted_out" && (c.phone || c.email)) ?? null;

/**
 * Retorno vencido primeiro; depois quem tem telefone e e-mail; por fim a feira mais próxima.
 * Retorno marcado para o futuro sai da fila até a data.
 */
export function buildQueue(rows: QueueRow[], f: Filter, userId: string, now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  const due = (r: QueueRow) => (r.next_action_at ? Date.parse(r.next_action_at) <= now.getTime() : false);
  const score = (r: QueueRow) => { const c = reachable(r); return c ? (c.phone ? 2 : 0) + (c.email ? 1 : 0) : 0; };
  // Feira já passada ou sem data vai para o fim.
  const day = (r: QueueRow) => (r.events?.starts_on && r.events.starts_on >= today ? r.events.starts_on : "9999");
  return rows
    .filter((r) => !r.next_action_at || due(r))
    .filter((r) => f.contact === "todos" || (f.contact === "com") === !!reachable(r))
    .filter((r) => f.owner === "todas" || (f.owner === "minhas" ? r.owner_id === userId : !r.owner_id))
    .sort((a, b) => Number(due(b)) - Number(due(a)) || score(b) - score(a) || day(a).localeCompare(day(b))
      || a.companies.name.localeCompare(b.companies.name, "pt-BR"));
}
