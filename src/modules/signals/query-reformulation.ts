/**
 * Reformulação de consultas (pedido do dono, 03/01/2027): das 23 consultas reais da rodada anterior
 * (biblioteca de 1.460 termos), 21 vieram vazias — hipótese do dono é que frases longas/compostas
 * (texto exato entre aspas) usam linguagem pouco comum em publicações reais, diferente da frase mais
 * curta e natural que uma pessoa realmente escreveria. Este módulo só SUGERE variações determinísticas
 * de um termo já existente na biblioteca canônica — nunca cria, soma ou substitui entradas dela (os
 * 1.460 continuam intocados; ver prospecting-library.ts). Cada variação carrega o id do termo
 * canônico de origem, para registrar desempenho separado da consulta original e de cada reformulação
 * (pedido do dono), sem confundir uma com a outra.
 *
 * Limitação assumida conscientemente: a "formulação natural equivalente" pedida pelo dono (ex.:
 * trocar "planejamento da distribuição de kits" por um sinônimo como "entrega de kits") exigiria um
 * dicionário de sinônimos por categoria ou uma IA avaliando cada termo — fora do escopo determinístico
 * e de custo zero deste módulo. Em vez disso, a variação "reduzida" e "palavras-chave" abaixo já
 * aproximam isso ao remover o verbo/fraseado de abertura e manter o núcleo substantivo do pedido, que
 * é o que geralmente aparece de fato no texto de uma publicação real.
 */
import type { Front, LibraryTerm } from "./prospecting-library";

export type ReformulationLabel = "original" | "sem_aspas" | "reduzida" | "palavras_chave";
export type Reformulation = { termId: string; label: ReformulationLabel; text: string };

const STOPWORDS = new Set(["de", "da", "do", "das", "dos", "para", "com", "em", "a", "o", "os", "as",
  "nossa", "nosso", "nossas", "nossos", "um", "uma", "e", "na", "no", "ao", "à", "às", "aos"]);

/** Fraseados de abertura comuns nos 1.460 termos que carregam pouco valor de busca sozinhos. */
const LEAD_PHRASES = [
  "planejamento da ", "planejamento de ", "planejamento do ",
  "preparativos para ", "preparativos da ", "preparativos do ", "preparativos de ",
  "estamos preparando ", "estamos organizando ", "estamos planejando ",
  "contratação de ", "cotação de ", "cotação aberta de ", "homologação de ",
  "orçamento de ", "solicitação de orçamento de ", "solicitação de orçamento aberta de ",
  "indicação de ", "alguém indica ", "alguém tem indicação de ", "alguém indica fornecedor de ",
  "procuro ", "procuramos ", "precisamos de ", "precisamos encomendar ", "precisamos realizar ",
  "buscamos ", "busco ", "buscamos fornecedor de ", "buscamos fornecedores para ", "buscamos parceiro para ",
  "chamada para fornecedores de ", "seleção de fornecedores para ", "fornecedores para ", "fornecedor de ",
];

export function stripQuotes(text: string): string {
  return text.trim().replace(/^"|"$/g, "").trim();
}

function stripLeadPhrase(text: string): string {
  const lower = text.toLowerCase();
  for (const phrase of LEAD_PHRASES) {
    if (lower.startsWith(phrase)) return text.slice(phrase.length).trim();
  }
  return text;
}

/** Últimas N palavras de conteúdo (sem stopword) — em frases nominais do português, o núcleo tende a ficar no fim. */
function coreKeywords(text: string, max = 3): string {
  const words = text.split(/\s+/).filter((w) => w && !STOPWORDS.has(w.toLowerCase()));
  return words.slice(-max).join(" ");
}

/** Gera as variações de UM termo da biblioteca canônica (ou qualquer LibraryTerm). Nunca muda o id/front/category do termo original. */
export function reformulations(term: Pick<LibraryTerm, "id" | "template">): Reformulation[] {
  const withoutEngine = term.template.replace(/site:linkedin\.com(?:\/posts)?\s*/i, "").trim();
  const semAspas = stripQuotes(withoutEngine);
  const reduzida = stripLeadPhrase(semAspas);
  const palavrasChave = coreKeywords(reduzida);

  const out: Reformulation[] = [{ termId: term.id, label: "original", text: term.template }];
  if (semAspas && semAspas !== term.template) out.push({ termId: term.id, label: "sem_aspas", text: semAspas });
  if (reduzida && reduzida !== semAspas) out.push({ termId: term.id, label: "reduzida", text: reduzida });
  if (palavrasChave && palavrasChave !== reduzida) out.push({ termId: term.id, label: "palavras_chave", text: palavrasChave });
  return out;
}

/**
 * Filtro temporal alternativo por frente (pedido do dono: "última semana" x "último mês" conforme a
 * natureza da oportunidade): demanda explícita e sinal futuro pedem urgência (semana); compradores
 * históricos/recorrentes toleram (e às vezes precisam) de uma janela mais ampla.
 */
export function alternativeDateFilter(front: Front): "semana" | "mes" {
  return front === "recurring" ? "mes" : "semana";
}
