/**
 * Avaliação interna da resposta estruturada (R38-06) e correções de data ou destino ditas pelo cliente.
 * Puro. Nada daqui é escrito para o cliente: a resposta continua saindo só de composeReply.
 */
import { extractFields, fieldLabel, parseDate, type Key, type Qualification, type Source } from "./rules";
import type { Lead } from "./service";

export type Correction = { field: "needed_by" | "destination"; from: string | null; to: string; messageId: string | null; at: string; quote: string };
export type Review = {
  confidence: "alta" | "média" | "baixa";
  needsReview: boolean; reasons: string[]; missing: Key[];
  /** De onde veio cada dado; `quote` é o trecho do cliente, quando há. */
  evidence: { field: Key; source: Source; value: string; agrees: boolean | null; quote: string | null }[];
  knowledgeIds: string[];
  /** Aguardam confirmação de uma pessoa. */
  corrections: Correction[];
};

const ESSENTIAL: Key[] = ["product", "quantity", "needed_by"];
const same = (a: string, b: string) => a.trim().toLocaleLowerCase("pt-BR") === b.trim().toLocaleLowerCase("pt-BR");
const day = (v: unknown) => (v ? (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10) : null);

/** A última mensagem do cliente que fala de data ou destino, se diferir do que está no registro. */
export function detectCorrections(lead: Pick<Lead, "messages" | "opp" | "request" | "corrected">, todayIso: string): Correction[] {
  const current = {
    needed_by: day(lead.opp.desired_delivery) ?? day(lead.request?.needed_by),
    destination: lead.opp.delivery_destination ?? lead.request?.city ?? null,
  };
  const newest = [...lead.messages].reverse();
  return (["needed_by", "destination"] as const).flatMap((field) => {
    const from = current[field];
    for (const m of newest) {
      // O que veio antes da última correção registrada já foi visto por uma pessoa.
      if (Date.parse(m.created_at) <= (lead.corrected?.[field] ?? 0)) break;
      // "Mudou de 10/03 para 20/02": vale a última data diferente da registrada.
      const dates = field === "needed_by"
        ? (m.body?.match(/(?<![\d/])\d{1,2}\/\d{1,2}(?:\/\d{2,4})?(?![\d/])/g) ?? []).flatMap((d) => parseDate(d, todayIso) ?? []) : [];
      const to = field === "needed_by" ? dates.filter((d) => d !== from).at(-1) ?? dates.at(-1) : extractFields(m.body ?? "", todayIso)[field];
      if (!to) continue;
      return from && same(from, to) ? [] : [{ field, from, to, messageId: m.id ?? null, at: new Date(m.created_at).toISOString(), quote: (m.body ?? "").slice(0, 200) }];
    }
    return [];
  });
}

export function assessReply(q: Qualification, lead: Lead, todayIso: string): Review {
  const said = lead.messages.map((m) => ({ body: m.body ?? "", fields: extractFields(m.body ?? "", todayIso) }));
  const evidence = (Object.entries(q.fields) as [Key, { value: string; source: Source }][]).map(([field, f]) => {
    const found = [...said].reverse().find((m) => m.fields[field]);
    const agrees = found ? same(String(found.fields[field]), f.value) : null;
    return { field, source: f.source, value: f.value, agrees, quote: found ? found.body.slice(0, 200) : null };
  });
  const corrections = detectCorrections(lead, todayIso);
  const missing = q.missing.filter((k) => ESSENTIAL.includes(k));
  const unsupported = evidence.filter((e) => ESSENTIAL.includes(e.field) && e.source === "IA" && e.agrees !== true);
  const conflicting = evidence.filter((e) => ESSENTIAL.includes(e.field) && e.agrees === false);
  const reasons = [
    q.needsHuman && (q.handoffReason ?? "Encaminhado para uma pessoa"),
    missing.length > 0 && `Falta: ${missing.map(fieldLabel).join(", ")}`,
    unsupported.length > 0 && `Só a IA informou: ${unsupported.map((e) => fieldLabel(e.field)).join(", ")}`,
    conflicting.length > 0 && `Mensagem diverge do registro: ${conflicting.map((e) => fieldLabel(e.field)).join(", ")}`,
    corrections.length > 0 && "O cliente informou data ou destino diferente: confirme",
  ].filter((r): r is string => !!r);
  // Calibração por regras: conflito, encaminhamento ou dado só da IA pesam mais que dado faltando.
  const confidence = q.needsHuman || unsupported.length || conflicting.length || missing.length > 1 ? "baixa" : missing.length || corrections.length ? "média" : "alta";
  return { confidence, needsReview: reasons.length > 0, reasons, missing: q.missing, evidence, knowledgeIds: q.knowledgeIds, corrections };
}
