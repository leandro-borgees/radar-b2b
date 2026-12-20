import type { Stats } from "@/modules/radar/ingest";

/** Só contagens: nunca nomes, para não expor a carteira protegida. */
export const summary = (s: Stats) =>
  `${s.events} evento(s), ${s.exhibitors} expositor(es), ${s.participations_new} participação(ões) nova(s), ${s.opportunities_new} oportunidade(s)` +
  (s.reviews ? `, ${s.reviews} para revisar` : "") + (s.blocked ? `, ${s.blocked} bloqueada(s) por conta protegida` : "") +
  (s.errors ? `, ${s.errors} com erro` : "") + ".";
