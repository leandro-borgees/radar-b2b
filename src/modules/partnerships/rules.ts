/** Regras puras de parcerias: classificação a partir do cadastro. Sugestão nunca vira acordo. */
import { fold } from "@/modules/radar/match";

export const KINDS = {
  advertising: "Agência de publicidade", events: "Eventos", stands: "Montadora de estandes", print: "Gráfica / comunicação visual",
  buffet: "Buffet", hr: "Consultoria de RH", signage: "Comunicação visual (letreiros)", congress: "Organizador de congressos",
  franchise: "Franquias", endomarketing: "Endomarketing", other: "Outro",
} as const;
export type Kind = keyof typeof KINDS;
export const POTENTIALS = { unknown: "não informado", low: "Baixo", medium: "Médio", high: "Alto" } as const;
export const STATUSES = {
  prospect: "Prospecto", contacted: "Contatado", negotiating: "Em negociação", active: "Ativo", inactive: "Inativo", declined: "Recusou",
} as const;

export type CompanyLike = {
  id: string; name: string; trade_name?: string | null; cnae?: string | null; segment?: string | null; site_url?: string | null; city?: string | null;
};

// Prefixos da CNAE 2.3 (subclasse só com dígitos). Vale a primeira regra que casar.
const BY_CNAE: [string, Kind][] = [
  ["7319001", "stands"], ["7311", "advertising"], ["82300", "events"], ["5620102", "buffet"], ["78", "hr"],
  ["3299003", "signage"], ["3299004", "signage"], ["1813", "print"],
];
const BY_WORD: [RegExp, Kind][] = [
  [/endomarketing/, "endomarketing"], [/\bestandes?\b|\bstands?\b/, "stands"], [/congressos?\b/, "congress"],
  [/\bfranquias?\b|franqueador/, "franchise"], [/\bbuffet\b|\bbufe\b/, "buffet"], [/comunicacao visual|letreiros?/, "signage"],
  [/\bgrafica\b/, "print"], [/publicidade|propaganda/, "advertising"], [/\beventos\b/, "events"], [/recursos humanos|consultoria (de|em) rh\b/, "hr"],
];

/** Tipo sugerido e o dado do cadastro que sustenta a sugestão; null se nada indica. */
export function classify(c: CompanyLike): { kind: Kind; evidence: string } | null {
  const text = fold([c.name, c.trade_name, c.segment].filter(Boolean).join(" "));
  // Palavra específica (endomarketing, estandes, congressos, franquia) é mais precisa que o CNAE.
  const specific = BY_WORD.slice(0, 4).find(([re]) => re.test(text));
  const cnae = (c.cnae ?? "").replace(/\D/g, "");
  const byCnae = cnae ? BY_CNAE.find(([prefix]) => cnae.startsWith(prefix)) : undefined;
  const word = specific ?? (byCnae ? undefined : BY_WORD.find(([re]) => re.test(text)));
  if (word) return { kind: word[1], evidence: `Cadastro da empresa contém "${word[0].exec(text)![0]}" no nome ou segmento` };
  if (byCnae) return { kind: byCnae[1], evidence: `CNAE ${c.cnae}${c.segment ? ` (${c.segment})` : ""} no cadastro da empresa` };
  return null;
}

export const companyKey = (companyId: string) => `company:${companyId}`;
export const manualKey = (name: string) => `name:${fold(name).replace(/\s+/g, " ").trim()}`;

export type HistoryEntry = { at: string; by: string; text: string };
export const history = (value: unknown): HistoryEntry[] => (Array.isArray(value) ? (value as HistoryEntry[]) : []);
export const appendHistory = (value: unknown, by: string, text: string, now = new Date()) =>
  [...history(value), { at: now.toISOString(), by, text: text.slice(0, 1000) }].slice(-200);
