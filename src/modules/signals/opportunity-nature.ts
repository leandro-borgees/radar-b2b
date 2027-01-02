/**
 * Natureza da oportunidade (pedido do dono, evolução da inteligência comercial): independente do
 * cluster ABC (nunca o substitui), distingue QUATRO tipos de comprador — imediato, recorrente,
 * antecipado, ou só em monitoramento — para que uma compra passada isolada nunca vire demanda atual
 * fictícia, e para que um comprador recorrente comprovado não seja tratado como igual a um sinal
 * genérico e fraco. Reaproveita os campos já existentes do sinal (status, fact_level, occurs_on,
 * dismiss_reason, kind) — nenhuma coluna nova, nenhuma migração.
 */
import type { Kind, Status, FactLevel } from "./signal";

export const OPPORTUNITY_NATURES = ["imediata", "recorrente_comprovado", "recorrente_provavel", "antecipada", "monitoramento"] as const;
export type OpportunityNature = (typeof OPPORTUNITY_NATURES)[number];

export const NATURE_LABEL: Record<OpportunityNature, string> = {
  imediata: "Oportunidade imediata",
  recorrente_comprovado: "Comprador recorrente (comprovado)",
  recorrente_provavel: "Comprador recorrente (provável)",
  antecipada: "Oportunidade antecipada",
  monitoramento: "Monitoramento comercial",
};

/** Ocasião é o tipo de fato, não necessariamente com data marcada ainda (inauguração sem data exata continua antecipada). */
const OCCASION_KINDS: Kind[] = ["exhibiting", "fair", "sponsor", "organizer", "convention", "anniversary",
  "inauguration", "launch", "campaign", "endomarketing", "enrollment", "university", "seasonal", "franchise", "expansion"];
const EXPLICIT_DEMAND_KINDS: Kind[] = ["ad_lead", "inbound"];

/** Palavras que indicam, no próprio texto, que a empresa repete a ação (pedido do dono: nunca presumir recorrência sem evidência). */
const RECURRENCE_WORDS = ["anual", "anualmente", "todo ano", "tradicional", "tradição", "mais uma edição", "próxima edição",
  "nova edição", "todos os anos", "de novo este ano", "mais um ano", "novamente", "desde 19", "desde 20"];
export const hasRecurrenceEvidence = (text: string) => RECURRENCE_WORDS.some((w) => text.toLowerCase().includes(w));

/** Texto do sinal que indica fato já concluído (mesma convenção do dismiss_reason do fluxo LinkedIn). */
const CONCLUDED_WORDS = ["já realizado", "já concluíd", "já foi realizad", "evento já", "ocasião já", "já aconteceu", "em andamento na própria data"];
export const looksConcluded = (text: string) => CONCLUDED_WORDS.some((w) => text.toLowerCase().includes(w));

/**
 * Evidência de que REALMENTE houve compra/distribuição de brinde/kit/presente (não só "o evento
 * aconteceu") — pedido do dono (evolução de 03/01/2027, seção 11): "evento concluído, sem
 * compra/recorrência/ocasião futura: descartar" vs "compra histórica comprovada, sem recorrência:
 * C/monitoramento". Um lançamento ou inauguração já concluído SEM nenhuma menção a brinde/kit/presente
 * não tem valor comercial de monitoramento — só um evento encerrado, sem comprador de brinde provado
 * (casos reais: Honda Samurai/Revemar, Mercedes-Benz/Divena). Já "presenteamos nossos colaboradores"
 * (Grupo Lins Ferrão) tem a palavra de ação de compra — fica para revisão como histórico.
 */
const PURCHASE_EVIDENCE_WORDS = ["brinde", "kit", "presente", "distribuímos", "entregamos", "presenteamos", "produzimos para", "recebemos"];
export const hasConfirmedPurchaseEvidence = (text: string) => PURCHASE_EVIDENCE_WORDS.some((w) => text.toLowerCase().includes(w));

export type SignalForNature = {
  kind: Kind; status: Status; factLevel: FactLevel; occursOn: string | null;
  dismissReason: string | null; evidence: string | null; description: string | null;
};

/**
 * Classifica UM sinal isolado, sem olhar o histórico de outros sinais da mesma empresa (isso é
 * `detectRecurrence`, que soma evidência de vários sinais). Sozinho, um sinal nunca passa de
 * "recorrente_provavel" — só vira "recorrente_comprovado" quando combinado com outras ocorrências
 * independentes da mesma empresa (seção 6: "quantidade de ocorrências independentes").
 */
export function classifySignalNature(s: SignalForNature): OpportunityNature {
  const text = `${s.evidence ?? ""} ${s.description ?? ""} ${s.dismissReason ?? ""}`;
  const concluded = s.status === "dismissed" && (looksConcluded(text) || looksConcluded(s.dismissReason ?? ""));

  if (concluded) {
    // Fato comprovadamente concluído: nunca demanda imediata. Vira monitoramento, ou recorrente
    // provável só se o PRÓPRIO texto já sugerir repetição (nunca inventada a partir do silêncio).
    return hasRecurrenceEvidence(text) ? "recorrente_provavel" : "monitoramento";
  }

  // Demanda explícita (pedido de orçamento/fornecedor) ou ocasião com data futura/confirmada: imediata.
  if (EXPLICIT_DEMAND_KINDS.includes(s.kind)) return "imediata";
  const today = new Date().toISOString().slice(0, 10);
  if (s.occursOn && s.occursOn >= today && (s.factLevel === "confirmed" || s.status === "new")) return "imediata";

  // Ocasião do tipo certo, mas ainda sem data/confirmação suficiente: antecipada (plano de expansão,
  // inauguração ainda sem data, franquia em fase de implantação etc.) — nunca promovida a imediata
  // sozinha (pedido do dono: "próximas inaugurações" sem data vira antecipada, não imediata).
  if (OCCASION_KINDS.includes(s.kind) && (s.factLevel === "hypothesis" || s.factLevel === "forecast")) return "antecipada";

  return "imediata";
}

export type CompanySignalGroup = { companyName: string; signals: SignalForNature[] };

/**
 * Recorrência exige MAIS DE UMA ocorrência independente (pedido do dono, seção 6: "quantidade de
 * ocorrências independentes"; seção 19: "uma publicação sobre a entrega de um kit não comprova,
 * sozinha, que a empresa compra kits mensalmente") — nunca promove a comprovada com um único sinal,
 * mesmo que ele mencione "anual" (isso dá só "provável": o texto promete recorrência, mas só uma
 * ocorrência real foi observada).
 */
export function detectRecurrence(group: CompanySignalGroup): "comprovada" | "provavel" | "desconhecida" {
  const independent = new Set(group.signals.map((s) => `${s.kind}:${s.occursOn ?? ""}:${(s.description ?? "").slice(0, 40)}`));
  const anyRecurrenceWord = group.signals.some((s) => hasRecurrenceEvidence(`${s.evidence ?? ""} ${s.description ?? ""}`));
  if (independent.size >= 2) return "comprovada";
  if (anyRecurrenceWord) return "provavel";
  return "desconhecida";
}

/**
 * Combina a classificação individual com a recorrência do grupo: só promove a "recorrente_comprovado"
 * quando a classificação individual já apontava para recorrência E o grupo tem >=2 ocorrências
 * independentes. Nunca promove uma oportunidade imediata/antecipada a recorrente sem evidência —
 * essas naturezas são preservadas como estão.
 */
export function classifyOpportunityNature(s: SignalForNature, group?: CompanySignalGroup): OpportunityNature {
  const single = classifySignalNature(s);
  if (single !== "recorrente_provavel" && single !== "monitoramento") return single;
  if (!group) return single;
  const recurrence = detectRecurrence(group);
  if (recurrence === "comprovada") return "recorrente_comprovado";
  if (recurrence === "provavel") return "recorrente_provavel";
  return single;
}
