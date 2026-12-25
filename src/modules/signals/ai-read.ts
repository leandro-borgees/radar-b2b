/** "Ler com IA": link ou texto de notícia/convite vira um rascunho para revisão. Nada é gravado. */
import { z } from "zod";
import { aiConfigured, askJson, type AiDeps } from "@/modules/ai/client";
import { asData } from "@/modules/ai/mask";
import { SYSTEM } from "@/modules/ai/tasks";
import { fetchAllowed } from "@/modules/radar/collect";
import { BlockedError } from "@/modules/radar/net";
import { decodeEntities, httpUrl } from "@/modules/radar/text";
import { DRAFT_RULES, draftSchema, toCandidate } from "./ai-draft";
import type { Candidate } from "./signal";

export const NO_KEY = "IA não configurada: cadastre ANTHROPIC_API_KEY (ou OPENAI_API_KEY e OPENAI_MODEL) no servidor. Você ainda pode preencher o sinal à mão.";
/** asData envia no máximo este tanto. */
const MAX_TEXT = 8000;
const schema = z.object({ found: z.boolean(), signal: draftSchema.nullable() });

/** Texto legível de uma página. O resultado continua sendo conteúdo não confiável. */
export function pageText(html: string, preferArticle = true): string {
  const clean = html.replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template|iframe|select)\b[\s\S]*?<\/\1>/gi, " ");
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(clean)?.[1] ?? "";
  const main = preferArticle ? /<article\b[\s\S]*<\/article>/i.exec(clean)?.[0] ?? /<main\b[\s\S]*<\/main>/i.exec(clean)?.[0] : undefined;
  const body = main ?? clean.replace(/<(head|nav|header|footer|aside|form)\b[\s\S]*?<\/\1>/gi, " ");
  return decodeEntities(`${title}\n${body.replace(/<title[\s\S]*?<\/title>/gi, " ")}`
    .replace(/<\/(p|div|li|h\d|tr)>|<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, " "))
    .replace(/[^\S\n]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
}

export type ReadResult = { draft: Candidate; notice?: string } | { error: string };

export async function readNews(deps: AiDeps, input: string, today: string,
  get: (url: string) => Promise<{ url: string; text: string }> = fetchAllowed): Promise<ReadResult> {
  const value = input.trim();
  if (!value) return { error: "Cole um link ou o texto da notícia." };
  if (!aiConfigured(deps)) return { error: NO_KEY };
  try {
    // Sem saldo, nem visita o site.
    if ((await deps.used()) >= deps.limit) return { error: "Limite mensal de IA atingido." };
    let text = value, source: { name: string; url: string | null } = { name: "Texto colado", url: null };
    const link = /^https?:\/\/\S+$/i.test(value) ? httpUrl(value) : null;
    if (link) {
      try {
        const page = await get(link);
        text = pageText(page.text);
        source = { name: new URL(page.url).hostname.replace(/^www\./, ""), url: page.url };
      } catch (e) {
        return { error: `${e instanceof BlockedError ? e.message : "Não foi possível abrir o link."} Copie o texto da página e cole aqui.` };
      }
      if (text.length < 20) return { error: "Não encontrei texto nessa página. Copie o texto e cole aqui." };
    }
    const system = `${SYSTEM}\nIdentifique no texto um fato que indique que uma empresa pode precisar de brindes. ` +
      `Se não houver empresa e fato claros, responda found=false e signal=null. ${DRAFT_RULES} ` +
      `Hoje é ${today}; use-o só para resolver datas relativas ou sem ano.`;
    const res = await askJson(deps, "signal_read", system, asData(text), schema);
    if ("error" in res) return { error: `${res.error}.` };
    const out = schema.parse(JSON.parse(res.json));
    const draft = out.found ? toCandidate(out.signal, source) : null;
    if (!draft) return { error: "A IA não encontrou empresa e fato claros nesse conteúdo." };
    return { draft, notice: text.length > MAX_TEXT ? "O conteúdo era longo: só o começo foi lido." : undefined };
  } catch (e) {
    console.error(e);
    return { error: "Falha na IA. Tente de novo ou preencha à mão." };
  }
}
