/** Zonas da cidade de São Paulo pelo CEP. Funções puras. */
export const ZONES = { leste: "Zona leste", norte: "Zona norte", sul: "Zona sul", oeste: "Zona oeste", centro: "Centro" } as const;
export type Zone = keyof typeof ZONES;

export function zoneOf(cep: string | null | undefined, city: string | null | undefined, state: string | null | undefined): Zone | null {
  if (state !== "SP" || city?.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase() !== "SAO PAULO") return null;
  const d = (cep ?? "").replace(/\D/g, "");
  if (d.length !== 8) return null;
  const n = Number(d.slice(0, 3));
  if (n >= 10 && n <= 19) return "centro";
  if (n >= 20 && n <= 29) return "norte";
  if ((n >= 30 && n <= 39) || (n >= 80 && n <= 84)) return "leste";
  // Pirituba, Jaraguá e Perus (051-052) são zona norte; Vila Andrade e Campo Limpo (057-058), zona sul.
  if (n === 51 || n === 52) return "norte";
  if ((n >= 40 && n <= 49) || (n >= 57 && n <= 59)) return "sul";
  if (n >= 50 && n <= 56) return "oeste";
  return null;
}

/** Zona leste primeiro, depois as demais; sem zona no fim. */
export const byZone = <T extends { zone: Zone | null }>(list: T[]) => {
  const order = Object.keys(ZONES);
  const at = (z: Zone | null) => (z ? order.indexOf(z) : order.length);
  return [...list].sort((a, b) => at(a.zone) - at(b.zone));
};
