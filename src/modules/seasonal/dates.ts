/**
 * Datas calculáveis por regra. Puro. SIPAT, feiras e eventos de empresa NÃO entram aqui:
 * a data deles só vem de uma pessoa ou de uma fonte conferida.
 */
import { addDays } from "@/modules/radar/deadline";

const iso = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const weekday = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();
/** n-ésimo dia da semana (0 = domingo) do mês. */
const nth = (y: number, m: number, day: number, n: number) => {
  const first = iso(y, m, 1);
  return addDays(first, ((day - weekday(first) + 7) % 7) + 7 * (n - 1));
};

/** Domingo de Páscoa (cálculo gregoriano de Meeus). */
export function easter(y: number) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return iso(y, Math.floor(n / 31), (n % 31) + 1);
}

export type Computed = { starts_on: string; ends_on: string; basis: string };
const one = (date: string, basis: string, end = date): Computed => ({ starts_on: date, ends_on: end, basis });

/** Chaves = nomes do calendário-base, sem acento e em minúsculas. */
const RULES: Record<string, (y: number) => Computed> = {
  "carnaval": (y) => one(addDays(easter(y), -50), "sábado a terça, 47 dias antes da Páscoa", addDays(easter(y), -47)),
  "pascoa": (y) => one(easter(y), "cálculo gregoriano da Páscoa"),
  "dia da mulher": (y) => one(iso(y, 3, 8), "data fixa, 8 de março"),
  "dia do consumidor": (y) => one(iso(y, 3, 15), "data fixa, 15 de março"),
  "dia das maes": (y) => one(nth(y, 5, 0, 2), "2º domingo de maio"),
  "dia dos pais": (y) => one(nth(y, 8, 0, 2), "2º domingo de agosto"),
  "dia do cliente": (y) => one(iso(y, 9, 15), "data fixa, 15 de setembro"),
  "dia das criancas": (y) => one(iso(y, 10, 12), "data fixa, 12 de outubro"),
  "outubro rosa": (y) => one(iso(y, 10, 1), "mês de outubro", iso(y, 10, 31)),
  "novembro azul": (y) => one(iso(y, 11, 1), "mês de novembro", iso(y, 11, 30)),
  "black friday": (y) => one(addDays(nth(y, 11, 4, 4), 1), "dia seguinte à 4ª quinta-feira de novembro"),
  "natal": (y) => one(iso(y, 12, 25), "data fixa, 25 de dezembro"),
};

const key = (name: string) => name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
export const computedDate = (name: string, year: number): Computed | null => RULES[key(name)]?.(year) ?? null;
