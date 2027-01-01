/**
 * Adaptador de pesquisa na web: interface comum + provedor Anthropic (ferramenta web_search, executada pela API).
 * Sem chave não há provedor: quem chama mostra o estado, nunca inventa resultado.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { claudeTokens, type AiDeps } from "@/modules/ai/client";
import { costMicros } from "@/modules/ai/provider";
import { httpUrl, isoDate } from "@/modules/radar/text";
import type { Quota, Slot } from "./quota";

export type SearchClient = {
  beta: { messages: { stream: (params: Anthropic.Beta.MessageCreateParamsNonStreaming, options?: { signal?: AbortSignal }) =>
    { finalMessage: () => Promise<Anthropic.Beta.BetaMessage> } } };
};
export type SearchDeps = Pick<AiDeps, "provider" | "model" | "limit" | "used" | "record" | "reserve" | "settle"> &
  {
  claude?: SearchClient; maxSearches?: number;
  /** Vaga diária/mensal reservada antes da primeira chamada paga. O servidor sempre informa. */
  quota?: Quota;
  /** Pausa de emergência: motivo para não fazer a chamada paga agora. */
  stopped?: () => Promise<string | null>;
};

/** `quotes` são trechos citados pela própria pesquisa; `publishedOn` é a data que ela informa para a página. */
export type SearchHit = { url: string; title: string; publishedOn: string | null; quotes: string[] };
export type Trace = {
  provider: string; model: string; queries: string[]; hits: SearchHit[];
  searches: number; inputTokens: number; outputTokens: number; costMicros: number | null;
};
export type SearchOutcome = { trace: Trace } & ({ text: string } | { error: string });
export type WebSearchProvider = {
  name: string;
  search(req: { system: string; prompt: string; purpose: string }): Promise<SearchOutcome>;
};

/** Os resultados de pesquisa entram como tokens de entrada: a reserva é bem maior que o pedido. */
export const RESERVE = 60_000;
export const MAX_SEARCHES = 4;
/** US$ 10 por mil pesquisas, além dos tokens (documentação oficial conferida em 26/12/2026). */
export const SEARCH_FEE_MICROS = 10_000;
const MAX_CONTINUATIONS = 2, DEADLINE_MS = 240_000;

export const sameUrl = (url: string) => url.replace(/#.*$/, "").replace(/\/+$/, "");

/**
 * Termo de pesquisa fixo e entre aspas (como os da biblioteca de prospecção) já é bem específico —
 * não precisa de tantas buscas por consulta quanto um pedido livre da tela. Cada busca custa tokens
 * de conteúdo lido; cortar esse teto para o agente de prospecção reduz o consumo por consulta sem
 * mexer no orçamento mensal (RESEARCH_MAX_SEARCHES, se definido, continua podendo sobrepor os dois).
 */
export function resolveMaxSearches(agent: string | undefined, envRaw: string | undefined): number {
  const n = Number(envRaw);
  if (envRaw !== undefined && Number.isInteger(n) && n > 0 && n <= 10) return n;
  return agent === "prospecting" ? 2 : MAX_SEARCHES;
}

export function anthropicWebSearch(deps: SearchDeps): WebSearchProvider | null {
  const { claude, model } = deps;
  if (deps.provider !== "anthropic" || !claude || !model) return null;
  return {
    name: "anthropic",
    async search({ system, prompt, purpose }) {
      const hits = new Map<string, SearchHit>();
      const trace: Trace = { provider: "anthropic", model, queries: [], hits: [], searches: 0, inputTokens: 0, outputTokens: 0, costMicros: null };
      let slot: Extract<Slot, { release: unknown }> | null = null, billingUnknown = false;
      const end = async (result: { text: string } | { error: string }): Promise<SearchOutcome> => {
        // Nada cobrado: a vaga volta. Na dúvida (tempo esgotado), continua contada.
        if (slot && !billingUnknown && !trace.searches && !trace.inputTokens && !trace.outputTokens) await slot.release();
        trace.hits = [...hits.values()];
        const tokens = costMicros(model, trace.inputTokens, trace.outputTokens);
        trace.costMicros = tokens === null ? null : tokens + trace.searches * SEARCH_FEE_MICROS;
        return { trace, ...result };
      };
      const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: prompt }];
      const signal = AbortSignal.timeout(DEADLINE_MS);
      let searchError = "";
      try {
        if (deps.quota) {
          const got = await deps.quota();
          if ("error" in got) return end(got);
          slot = got;
        }
        for (let turn = 0; turn <= MAX_CONTINUATIONS; turn++) {
          const over = { error: "Limite de IA (do dia ou do mês) insuficiente para uma busca." };
          let reservation: string | null = null;
          if (deps.reserve) {
            reservation = await deps.reserve(purpose, RESERVE);
            if (!reservation) return end(over);
          } else if ((await deps.used()) + RESERVE > deps.limit) return end(over);
          const charge = async (tokens: number, input = 0, output = 0, searches = 0) => {
            if (reservation) await deps.settle!(reservation, tokens, { input, output, extraMicros: searches * SEARCH_FEE_MICROS });
            else if (tokens) await deps.record(purpose, tokens);
          };
          const stopped = await deps.stopped?.();
          if (stopped) {
            await charge(0);
            return end({ error: stopped });
          }
          let res: Anthropic.Beta.BetaMessage;
          try {
            res = await claude.beta.messages.stream({
              model, max_tokens: 16000, system, messages: [...messages],
              tools: [{ type: "web_search_20260318", name: "web_search", max_uses: deps.maxSearches ?? MAX_SEARCHES, allowed_callers: ["direct"],
                user_location: { type: "approximate", city: "São Paulo", region: "São Paulo", country: "BR", timezone: "America/Sao_Paulo" } }],
              output_config: { effort: "low" },
            }, { signal }).finalMessage();
          } catch (e) {
            // Interrompida por tempo, a chamada pode ter sido cobrada sem informar o uso: conta a reserva.
            billingUnknown = signal.aborted;
            await charge(signal.aborted ? RESERVE : 0);
            throw e;
          }
          const total = claudeTokens(res.usage), output = res.usage.output_tokens, searches = res.usage.server_tool_use?.web_search_requests ?? 0;
          await charge(total, total - output, output, searches);
          trace.inputTokens += total - output;
          trace.outputTokens += output;
          trace.searches += searches;
          for (const block of res.content) {
            if (block.type === "server_tool_use") {
              const q = (block.input as { query?: unknown } | null)?.query;
              if (typeof q === "string") trace.queries.push(q.slice(0, 300));
            } else if (block.type === "web_search_tool_result") {
              if (!Array.isArray(block.content)) { searchError = block.content.error_code; continue; }
              for (const r of block.content) {
                const url = httpUrl(r.url);
                if (url) hits.set(sameUrl(url), { url, title: (r.title ?? "").slice(0, 300), publishedOn: pageDate(r.page_age), quotes: [] });
              }
            } else if (block.type === "text") {
              for (const c of block.citations ?? []) {
                if (c.type !== "web_search_result_location") continue;
                const hit = hits.get(sameUrl(c.url));
                if (hit && hit.quotes.length < 3) hit.quotes.push(c.cited_text.slice(0, 200));
              }
            }
          }
          if (res.stop_reason === "pause_turn") {
            messages.push({ role: "assistant", content: res.content });
            continue;
          }
          if (res.stop_reason !== "end_turn") return end({ error: "A IA não concluiu a busca. Tente um pedido mais específico." });
          if (!hits.size && searchError) return end({ error: `A pesquisa na web falhou (${searchError}).` });
          // A resposta final vem depois do último resultado de pesquisa; citações a dividem em vários blocos.
          const last = res.content.findLastIndex((b) => b.type === "web_search_tool_result");
          return end({ text: res.content.slice(last + 1).flatMap((b) => (b.type === "text" ? [b.text] : [])).join("") });
        }
        return end({ error: "A busca demorou demais. Tente um pedido mais específico." });
      } catch (e) {
        console.error(e);
        return end({ error: "Falha na busca. Tente de novo em instantes." });
      }
    },
  };
}

/** `page_age` vem como texto livre ("April 30, 2025"); o que não for data vira nulo. */
function pageDate(age: string | null | undefined) {
  if (!age || !/\b20\d{2}\b/.test(age)) return null;
  const t = Date.parse(`${age} 12:00 UTC`);
  return Number.isNaN(t) ? null : isoDate(new Date(t).toISOString().slice(0, 10));
}
