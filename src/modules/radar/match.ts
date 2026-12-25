/** Normalização e casamento de empresas. Nome parecido nunca funde: vai para revisão. */
export type Candidate = { id: string; name: string; document: string | null; domain: string | null; aliases: string[] };
export type Incoming = { company: string; document?: string | null; domain?: string | null };

export const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
export const normalizeName = (s: string) => fold(s)
  .replace(/\bs[./]\s?a\b\.?/g, " ")
  .replace(/[^a-z0-9]+/g, " ")
  .replace(/\b(ltda|eireli|epp|me|sa)\s*$/g, "")
  .replace(/\b(ltda|eireli|epp|me|sa)\s*$/g, "")
  .trim();
export const normalizeDocument = (s?: string | null) => {
  const d = (s ?? "").replace(/\D/g, "");
  return d.length === 11 || d.length === 14 ? d : null;
};
// Perfil em rede social não identifica a empresa: usá-lo como domínio uniria empresas diferentes.
const SHARED_DOMAIN = /(^|\.)(instagram\.com|facebook\.com|linkedin\.com|linktr\.ee|wa\.me|whatsapp\.com|youtube\.com|tiktok\.com|twitter\.com|x\.com)$/;
export const normalizeDomain = (s?: string | null) => {
  const d = (s ?? "").trim().toLowerCase().replace(/^[a-z]+:\/\//, "").split(/[/?#:]/)[0].replace(/^www\./, "");
  return /^[^\s@]+\.[a-z]{2,}$/.test(d) && !SHARED_DOMAIN.test(d) ? d : null;
};

export type Match = { kind: "match"; id: string } | { kind: "review"; candidateId: string } | { kind: "new" };

export function matchCompany(incoming: Incoming, list: Candidate[]): Match {
  const document = normalizeDocument(incoming.document), domain = normalizeDomain(incoming.domain);
  const byDocument = document ? list.find((c) => c.document === document) : undefined;
  if (byDocument) return { kind: "match", id: byDocument.id };
  const conflicts = (c: Candidate) =>
    Boolean((document && c.document && c.document !== document) || (domain && c.domain && normalizeDomain(c.domain) !== domain));
  const byDomain = domain ? list.find((c) => normalizeDomain(c.domain) === domain) : undefined;
  if (byDomain) return conflicts(byDomain) ? { kind: "review", candidateId: byDomain.id } : { kind: "match", id: byDomain.id };

  const raw = fold(incoming.company);
  const exact = list.filter((c) => [c.name, ...c.aliases].some((n) => fold(n) === raw));
  if (exact.length === 1 && !conflicts(exact[0])) return { kind: "match", id: exact[0].id };
  if (exact.length) return { kind: "review", candidateId: exact[0].id };

  const name = normalizeName(incoming.company);
  if (!name) return { kind: "new" };
  const similar = list.find((c) => [c.name, ...c.aliases].some((other) => {
    const n = normalizeName(other);
    if (!n) return false;
    if (n === name || n.replace(/ /g, "") === name.replace(/ /g, "")) return true;
    // Um nome contido no outro, por palavras inteiras.
    const [short, long] = n.length < name.length ? [n, name] : [name, n];
    return short.length >= 5 && ` ${long} `.includes(` ${short} `);
  }));
  return similar && !conflicts(similar) ? { kind: "review", candidateId: similar.id } : { kind: "new" };
}

const yearOf = (s?: string | null) => /\b(20\d{2})\b/.exec(s ?? "")?.[1];
/** Chave da série (sem ano nem número da edição) e edição anual. */
export function eventKeys(e: { name: string; edition?: string | null; startsOn?: string | null }) {
  const series = normalizeName(e.name.replace(/\b20\d{2}\b/g, " ").replace(/\b\d+\s*[ªº°]/g, " "));
  return {
    seriesKey: (series || fold(e.name)).replace(/ /g, "-").slice(0, 120),
    edition: e.edition?.trim() || e.startsOn?.slice(0, 4) || yearOf(e.name) || "sem-data",
  };
}
