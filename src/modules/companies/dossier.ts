/** Dossiê comercial por regras, só com o que está gravado. Puro. */
import { DEPARTMENT_LABEL, effectiveStatus, isUsable, type Contact, type Department } from "@/modules/contacts/classify";
import { KIND_LABEL, type Kind } from "@/modules/signals/signal";
import { fold } from "@/modules/radar/match";
import { ZONES, type Zone } from "@/modules/prospecting/zones";

export type DossierCompany = {
  name: string; trade_name: string | null; document: string | null; cnae: string | null; segment: string | null;
  domain: string | null; city: string | null; state: string | null; zone: string | null; size_band: string | null;
};
export type DossierEvent = { name: string; starts_on: string | null; role: string; url: string | null };
export type DossierSignal = {
  kind: string; description: string; status: string; occurs_on: string | null; source_url: string | null;
  expires_on?: string | null; fact_level?: string | null;
};
const FACT: Record<string, string> = { hypothesis: " (hipótese)", forecast: " (previsão)" };
export type DossierProduct = { id: string; name: string; description: string | null; min_quantity: number };
export type DossierInput = {
  company: DossierCompany; events: DossierEvent[]; signals: DossierSignal[];
  contacts: (Contact & { lastSeen?: string | null })[]; products: DossierProduct[]; today: string;
};

type Theme = { departments: Department[]; words: string[] };
const FAIR: Theme = { departments: ["marketing", "eventos"], words: ["caneta", "sacola", "ecobag", "bloco", "chaveiro", "cordao", "cracha"] };
const PARTY: Theme = { departments: ["marketing", "rh"], words: ["kit", "caneca", "copo", "garrafa", "squeeze"] };
const PEOPLE: Theme = { departments: ["rh"], words: ["kit", "caneca", "mochila", "garrafa", "caderno"] };
const STUDY: Theme = { departments: ["marketing", "administrativo"], words: ["caderno", "caneta", "mochila", "squeeze"] };
const THEMES: Partial<Record<Kind, Theme>> = {
  exhibiting: FAIR, fair: FAIR, sponsor: FAIR, organizer: FAIR, convention: FAIR,
  anniversary: PARTY, inauguration: PARTY, launch: PARTY, seasonal: PARTY,
  hiring: PEOPLE, endomarketing: PEOPLE, enrollment: STUDY, university: STUDY,
  public_purchase: { departments: ["compras"], words: [] }, campaign: { departments: ["marketing"], words: ["brinde", "kit"] },
};

export function buildDossier(i: DossierInput, now = new Date()) {
  const c = i.company;
  // Ocasião passada ou vencida fica no histórico, não orienta a abordagem.
  const signals = i.signals.filter((s) => s.status !== "dismissed" && s.status !== "expired"
    && !(s.occurs_on && s.occurs_on < i.today) && !(s.expires_on && s.expires_on < i.today));
  const upcoming = i.events.filter((e) => e.starts_on && e.starts_on >= i.today);
  const kinds = [...new Set([...signals.map((s) => s.kind as Kind), ...(upcoming.length ? ["exhibiting" as const] : [])])];
  const themes = kinds.flatMap((k) => THEMES[k] ?? []);
  const words = [...new Set(themes.flatMap((t) => t.words))];
  const products = i.products
    .map((p) => ({ p, word: words.find((w) => new RegExp(`\\b${w}`).test(fold(`${p.name} ${p.description ?? ""}`))) }))
    .flatMap(({ p, word }) => (word ? [{ id: p.id, name: p.name, minQuantity: p.min_quantity, reason: `combina com "${word}" para este tipo de ocasião` }] : []))
    .slice(0, 5);
  const departments = [...new Set(themes.flatMap((t) => t.departments))];
  const targets = departments.length ? departments : (["marketing", "compras"] as Department[]);

  const usable = i.contacts.filter((x) => isUsable(x, now));
  const inTarget = usable.find((x) => x.department && targets.includes(x.department));
  const confirmed = usable.some((x) => effectiveStatus(x, x.lastSeen, now) === "validated");
  const nextStep = !usable.length ? "Buscar ou cadastrar um contato aproveitável antes de abordar."
    : !confirmed ? `Conferir se o contato ${inTarget ? `de ${DEPARTMENT_LABEL[inTarget.department!]}` : "disponível"} é mesmo desta empresa (ligação ou site) antes de abordar.`
    : !signals.length && !upcoming.length ? "Procurar um motivo concreto (evento ou sinal) antes da abordagem."
    : !upcoming.length && signals.every((s) => s.fact_level !== "confirmed") ? "Confirmar a ocasião (há só hipótese ou previsão) antes de citá-la na abordagem."
    : `Abordar ${targets.map((d) => DEPARTMENT_LABEL[d]).join(" ou ")} citando a ocasião registrada.`;

  const limitations = [
    !c.document && "CNPJ não informado.",
    !c.cnae && "CNAE não informado.",
    !c.domain && "Site não identificado.",
    !c.size_band && "Porte não informado.",
    !usable.length && "Nenhum contato aproveitável.",
    usable.length > 0 && !confirmed && "Nenhum contato confirmado por uma pessoa: a validação técnica não prova que pertence à empresa.",
    !usable.some((x) => x.kind === "decision_maker") && "Nenhum decisor identificado com evidência.",
    !signals.length && !upcoming.length && "Nenhum sinal ou evento futuro registrado.",
    products.length === 0 && (i.products.length ? "Nenhum produto do catálogo combina com os sinais por regra." : "Catálogo sem produtos publicados."),
    "Produtos e departamentos são sugestões por regra, não interesse declarado pela empresa.",
  ].filter((x): x is string => Boolean(x));

  return {
    context: [
      c.segment ?? (c.cnae ? `CNAE ${c.cnae}` : "Segmento não informado"),
      [c.city, c.state].filter(Boolean).join("/") || "Local não informado",
      c.zone && c.zone in ZONES ? ZONES[c.zone as Zone] : null,
      c.size_band ? `Porte na Receita: ${c.size_band}` : null,
    ].filter(Boolean).join(" · "),
    signals: [
      ...upcoming.map((e) => ({ label: `Participa de ${e.name}`, date: e.starts_on, url: e.url })),
      ...signals.map((s) => ({ label: `${KIND_LABEL[s.kind as Kind] ?? s.kind}${FACT[s.fact_level ?? ""] ?? ""}: ${s.description}`, date: s.occurs_on, url: s.source_url })),
    ].slice(0, 10),
    products, departments: targets, departmentsFromSignals: departments.length > 0, nextStep, limitations,
  };
}
export type Dossier = ReturnType<typeof buildDossier>;
