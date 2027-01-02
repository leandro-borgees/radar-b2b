/** Contadores, origens e clusters da tela "Leads novos". Funções puras sobre a lista já carregada. */
import { isNewWithin, isUnapproached, PROXIMITY_LABEL, TIER_HINT, TIER_LABEL, type ContactTier, type LeadState, type Proximity } from "./lead";

export type Lead = {
  id: string; createdAt: string; state: LeadState; tier: ContactTier;
  segment: string; sizeBand: string | null; proximity: Proximity;
  eventId: string | null; eventName: string | null;
};
type Event = { id: string; name: string; starts_on: string | null };

/** Os 3 contadores somam sempre o total — é a reconciliação que o dono pediu pra ver na tela. */
export function counters(leads: Lead[], now: Date) {
  const novos30 = leads.filter((l) => isNewWithin(l.createdAt, 30, now)).length;
  const porTier = (t: ContactTier) => leads.filter((l) => l.tier === t).length;
  const aguardando = leads.filter((l) => l.state === "abordado").length;
  const respondidos = leads.filter((l) => l.state === "respondeu").length;
  return {
    novos30: { label: `Novos em 30 dias`, value: novos30, hint: "entraram nos últimos 30 dias" },
    tiers: (["pode_abordar", "tem_sem_permissao", "sem_contato"] as const).map((t) => ({
      key: t, label: TIER_LABEL[t], value: porTier(t), hint: TIER_HINT[t],
    })),
    aguardando: { label: "Aguardando resposta", value: aguardando, hint: "já foi abordado e ainda não respondeu" },
    respondidos: { label: "Respondidos", value: respondidos, hint: "o cliente já respondeu" },
    total: leads.length,
  };
}

export function originsSummary(leads: Lead[], events: Event[], now: Date) {
  const byEvent = new Map<string, Lead[]>();
  for (const l of leads) {
    if (!l.eventId) continue;
    byEvent.set(l.eventId, [...(byEvent.get(l.eventId) ?? []), l]);
  }
  const fromEvents = events.map((e) => {
    const list = byEvent.get(e.id) ?? [];
    return {
      id: e.id, name: e.name, startsOn: e.starts_on, total: list.length,
      novos: list.filter((l) => isNewWithin(l.createdAt, 30, now)).length,
      naoAbordados: list.filter((l) => isUnapproached(l.state)).length,
    };
  }).filter((e) => e.total > 0).sort((a, b) => b.total - a.total);
  const semEvento = leads.filter((l) => !l.eventId).length;
  return { fromEvents, semEvento };
}

export function clusters(leads: Lead[]) {
  const by = (key: (l: Lead) => string) => {
    const map = new Map<string, Lead[]>();
    for (const l of leads) map.set(key(l), [...(map.get(key(l)) ?? []), l]);
    return [...map.entries()].map(([label, list]) => ({
      label, total: list.length, naoAbordados: list.filter((l) => isUnapproached(l.state)).length,
    })).sort((a, b) => b.total - a.total);
  };
  const proximityLabel = (l: Lead) => l.proximity ? PROXIMITY_LABEL[l.proximity] : "Sem feira ligada";
  const porSegmento = by((l) => l.segment);
  const porPorte = by((l) => l.sizeBand ?? "Porte não informado");
  const porProximidade = by(proximityLabel);
  /** Quando o cluster inteiro é "não informado", uma lista de 1 item não é informação — vira um aviso. */
  const allUninformed = (list: { label: string; total: number }[], uninformedLabel: string) =>
    list.length === 1 && list[0].label === uninformedLabel;
  return {
    porSegmento, porPorte, porProximidade,
    segmentoVazio: allUninformed(porSegmento, "Ramo não informado"),
    porteVazio: allUninformed(porPorte, "Porte não informado"),
    contato: (["pode_abordar", "tem_sem_permissao", "sem_contato"] as const).map((t) => ({
      label: TIER_LABEL[t],
      total: leads.filter((l) => l.tier === t).length,
      naoAbordados: leads.filter((l) => l.tier === t && isUnapproached(l.state)).length,
    })),
  };
}
