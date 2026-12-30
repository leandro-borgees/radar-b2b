/** Contadores, origens e clusters da tela "Leads novos". Funções puras sobre a lista já carregada. */
import { isNewWithin, isUnapproached, type LeadState } from "./lead";

export type Lead = {
  id: string; createdAt: string; state: LeadState; hasContact: boolean; canApproach: boolean;
  segment: string; sizeBand: string | null; proximity: "ate_30" | "31_90" | "mais_90" | null;
  eventId: string | null; eventName: string | null;
};
type Event = { id: string; name: string; starts_on: string | null };

export function counters(leads: Lead[], now: Date) {
  const novos7 = leads.filter((l) => isNewWithin(l.createdAt, 7, now)).length;
  const novos30 = leads.filter((l) => isNewWithin(l.createdAt, 30, now)).length;
  const naoAbordados = leads.filter((l) => isUnapproached(l.state)).length;
  const comContato = leads.filter((l) => l.canApproach).length;
  const aguardando = leads.filter((l) => l.state === "abordado").length;
  const respondidos = leads.filter((l) => l.state === "respondeu").length;
  return [
    { key: "novos7", label: "Novos em 7 dias", value: novos7, formula: "created_at nos últimos 7 dias" },
    { key: "novos30", label: "Novos em 30 dias", value: novos30, formula: "created_at nos últimos 30 dias" },
    { key: "nao_abordados", label: "Não abordados", value: naoAbordados, formula: "sem contato registrado, sem resposta e sem descarte" },
    { key: "pode_abordar", label: "Com contato utilizável", value: comContato, formula: "tem telefone com permissão ou e-mail usável" },
    { key: "aguardando", label: "Aguardando resposta", value: aguardando, formula: "já foi contatado e ainda não respondeu" },
    { key: "respondidos", label: "Respondidos", value: respondidos, formula: "cliente já respondeu" },
  ] as const;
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
  const proximityLabel = (l: Lead) => l.proximity === "ate_30" ? "Feira em até 30 dias"
    : l.proximity === "31_90" ? "Feira em 31–90 dias" : l.proximity === "mais_90" ? "Feira há mais de 90 dias" : "Sem feira ligada";
  return {
    porSegmento: by((l) => l.segment),
    porPorte: by((l) => l.sizeBand ?? "Porte não informado"),
    porProximidade: by(proximityLabel),
    contato: [
      { label: "Com contato utilizável", total: leads.filter((l) => l.canApproach).length, naoAbordados: leads.filter((l) => l.canApproach && isUnapproached(l.state)).length },
      { label: "Sem contato utilizável", total: leads.filter((l) => !l.canApproach).length, naoAbordados: leads.filter((l) => !l.canApproach && isUnapproached(l.state)).length },
    ],
  };
}
