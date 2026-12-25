/**
 * Calendário-base 2027. Puro: serve de ponto de partida e é totalmente editável na tela.
 * "confirmed" só onde o dia foi lido na página do organizador em 25/12/2026; o resto tem apenas o mês.
 */
import { addDays } from "@/modules/radar/deadline";

export const BASE_YEAR = 2027;
export const READ_ON = "2026-12-25";
export const PORTARIA_URL = "https://legislacao.prefeitura.sp.gov.br/portaria-prefeito-pref-1617-de-16-de-dezembro-de-2026";
const PORTARIA = "Portaria PREF 1.617/2026 (SP)";
const PROJECT = "Calendário-base do projeto (a conferir)";

export const CATEGORIES = ["seasonal", "fair", "corporate", "civic", "sports"] as const;
export type Category = (typeof CATEGORIES)[number];
export const CATEGORY_LABEL: Record<Category, string> =
  { seasonal: "Sazonal", fair: "Feira", corporate: "Corporativo", civic: "Cidade", sports: "Esporte" };

export type BaseEvent = {
  name: string; year: number; month: number; category: Category; city: string | null;
  starts_on: string | null; ends_on: string | null; date_status: "estimated" | "confirmed";
  source_name: string; source_url: string | null;
};

/** Datas lidas na fonte: [início, fim, endereço lido]. */
export const CONFIRMED: Record<string, [string, string, string]> = {
  "ABCasa Fair": ["2027-02-14", "2027-02-17", "https://www.abcasa.org.br/"],
  "Expo Revestir": ["2027-02-22", "2027-02-26", "https://www.exporevestir.com.br/"],
  "ABRIN": ["2027-04-04", "2027-04-07", "https://www.abrin.com.br/"],
  "FEICON": ["2027-04-06", "2027-04-09", "https://www.feicon.com.br/"],
  "Automec": ["2027-04-20", "2027-04-24", "https://www.automecfeira.com.br/"],
  "Bett Brasil": ["2027-05-04", "2027-05-07", "https://brasil.bettshow.com/"],
  "APAS Show": ["2027-05-17", "2027-05-20", "https://apasshow.com/"],
  "Hospitalar": ["2027-05-18", "2027-05-21", "https://www.hospitalar.com/"],
  "Eletrolar Show": ["2027-06-21", "2027-06-24", "https://eletrolarshow.com.br/en/brazilian-exhibitors/"],
  "Escolar Office Brasil": ["2027-08-01", "2027-08-04", "https://www.escolarofficebrasil.com.br/"],
  "Pet South America": ["2027-08-11", "2027-08-13", "https://www.petsa.com.br/"],
  "Beauty Fair": ["2027-09-04", "2027-09-07", "https://www.beautyfair.com.br/"],
  "GP de São Paulo de Fórmula 1": ["2027-11-05", "2027-11-07", "https://ticketing.formula1.com/brazil/"],
  "M&T Expo": ["2027-11-16", "2027-11-19", "https://www.mtexpo.com.br/"],
};

/** "nome|categoria"; multi-meses entram no primeiro mês. Itens citados na Portaria (mês conferido lá). */
const FROM_PORTARIA: Record<number, string[]> = {
  1: ["Aniversário de São Paulo|civic", "Desfiles oficiais do Carnaval|civic", "Carnaval de Rua|civic",
    "Megashow na Avenida Paulista|civic", "São Paulo Restaurant Week|civic"],
  2: ["ABCasa Fair|fair", "DW! Semana de Design de São Paulo|fair", "Expo Revestir|fair"],
  3: ["Fórmula E|sports", "Yes Móvel Show|fair", "Lollapalooza Brasil|civic"],
  4: ["Maratona Internacional de São Paulo|sports", "ABRIN|fair", "Fruit Attraction São Paulo|fair", "Anuga Festival|fair",
    "FEICON|fair", "SP-Arte|fair", "Comida di Buteco|civic", "Intermodal South America|fair", "Automec|fair",
    "Gamescom Latam|fair", "Arnold Sports Festival South America|sports"],
  5: ["Bett Brasil|fair", "Expomafe|fair", "APAS Show|fair", "Fispal Foodservice e Fispal Sorvetes|fair", "Hospitalar|fair",
    "Virada Cultural|civic", "Feira do Livro|fair", "Marcha para Jesus|civic", "Parada do Orgulho LGBT+|civic", "BFShow|fair",
    "São João de Nóis Tudim|civic"],
  6: ["Taste São Paulo|civic", "FCE Cosmetique|fair", "Exposec|fair", "Natural Tech|fair", "CASACOR|fair", "Eletrolar Show|fair",
    "Só Track Boa|civic", "Copa do Mundo Feminina da FIFA|sports"],
  7: ["Anime Friends|fair", "Mega Artesanal|fair", "WEC 6 Horas de São Paulo|sports", "Fórum E-Commerce|corporate",
    "SP City Marathon|sports"],
  8: ["Escolar Office Brasil|fair", "São Julhão Festival SP|civic", "Festival Interlagos Automóveis|fair", "Jornada do Patrimônio|civic",
    "SP2B São Paulo Beyond Business|corporate", "Pet South America|fair", "Festival Interlagos Motos|fair", "SP Gastronomia|civic"],
  9: ["Domingo Aéreo|civic", "Beauty Fair|fair", "Summer Beats Festival|civic", "Virada Esportiva|sports", "The Town|civic",
    "Ironman 70.3 São Paulo|sports", "Bienal de Arte de São Paulo|civic", "SP Open|sports"],
  10: ["Expo CIEE|fair", "São Paulo Fashion Week|fair", "São Paulo Oktoberfest|civic", "Mesa São Paulo|civic", "Salão do Automóvel|fair"],
  11: ["GP de São Paulo de Fórmula 1|sports", "M&T Expo|fair", "Expo Consciência Negra|fair", "Virada Sustentável|civic",
    "Pixel Show|fair"],
  12: ["Festejos natalinos da cidade|civic", "CCXP|fair", "Primavera Sound|civic", "Stock Car Pro Series|sports",
    "Corrida de São Silvestre|sports", "Réveillon na Paulista|civic"],
};

/** Datas comerciais e corporativas que não estão na Portaria. */
const FROM_PROJECT: Record<number, string[]> = {
  1: ["Volta às aulas|seasonal", "Onboarding de início de ano|corporate"],
  2: ["Carnaval|seasonal"],
  3: ["Dia da Mulher|seasonal", "Dia do Consumidor|seasonal", "Eventos corporativos de março|corporate"],
  4: ["Páscoa|seasonal"],
  5: ["Dia das Mães|seasonal"],
  6: ["Festas juninas|seasonal", "Campanhas esportivas|sports"],
  7: ["Convenções de meio de ano|corporate", "Férias escolares|seasonal"],
  8: ["Dia dos Pais|seasonal"],
  9: ["Dia do Cliente|seasonal"],
  10: ["Outubro Rosa|seasonal", "Dia das Crianças|seasonal"],
  11: ["Novembro Azul|seasonal", "Black Friday|seasonal"],
  12: ["Confraternizações|corporate", "Natal|seasonal", "Kits corporativos de fim de ano|corporate"],
};

const build = (map: Record<number, string[]>, source: string, url: string | null, city: string | null): BaseEvent[] =>
  Object.entries(map).flatMap(([month, list]) => list.map((entry) => {
    const [name, category] = entry.split("|") as [string, Category];
    const seen = CONFIRMED[name];
    return {
      name, year: BASE_YEAR, month: Number(month), category, city,
      starts_on: seen?.[0] ?? null, ends_on: seen?.[1] ?? null,
      date_status: seen ? "confirmed" as const : "estimated" as const,
      source_name: seen ? `Página do organizador (lida em ${READ_ON.split("-").reverse().join("/")})` : source,
      source_url: seen?.[2] ?? url,
    };
  }));

export const BASE_EVENTS: BaseEvent[] = [
  ...build(FROM_PORTARIA, PORTARIA, PORTARIA_URL, "São Paulo"),
  ...build(FROM_PROJECT, PROJECT, null, null),
];

export const MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

/**
 * Quando começar a prospectar. Sem dia confirmado, parte do primeiro dia do mês e a data é só aproximada.
 */
export function prospectFrom(e: { year: number; month: number; starts_on: string | null; lead_days: number }) {
  const start = e.starts_on ?? `${e.year}-${String(e.month).padStart(2, "0")}-01`;
  return { date: addDays(start, -e.lead_days), approximate: !e.starts_on };
}
