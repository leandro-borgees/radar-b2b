export type Fetch = typeof fetch;

export class ProviderError extends Error {
  constructor(message: string, readonly status: number, readonly code?: number) { super(message); }
}

type ErrorBody = { error?: string | { code?: number; message?: string; error_user_msg?: string; details?: { errors?: { message?: string }[] }[] } };

/** Espera entre tentativas de leitura; trocável nos testes. */
export const waiting = { sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)) };
const RETRIES = 2, MAX_WAIT_MS = 15_000;
/** Limite de chamadas da Meta chega também com HTTP 400: o que vale é o código do erro. */
const metaThrottled = (code?: number) => code !== undefined && ([4, 17, 32, 613].includes(code) || (code >= 80000 && code <= 80014));

/**
 * Nunca inclui URL, cabeçalhos ou corpo enviado na mensagem de erro (podem conter tokens).
 * Só leitura (`read: true`) é repetida após excesso de chamadas; escrita é enviada uma única vez.
 */
export async function json<T = Record<string, unknown>>(f: Fetch, url: string, init: RequestInit = {},
  opts: { read?: boolean } = {}): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const res = await f(url, { ...init, signal: AbortSignal.timeout(30_000) });
    const body: unknown = await res.json().catch(() => null);
    if (res.ok) return body as T;
    const err = ((Array.isArray(body) ? body[0] : body) as ErrorBody | null)?.error;
    const quota = res.status === 429 || (typeof err === "object" && metaThrottled(err.code));
    if (opts.read && attempt < RETRIES && (quota || res.status === 503)) {
      const after = Number(res.headers?.get("retry-after"));
      const wait = after > 0 ? after * 1000 : 1000 * 2 ** attempt;
      // Espera longa fica para a próxima rodada do job.
      if (wait <= MAX_WAIT_MS) {
        await waiting.sleep(wait);
        continue;
      }
    }
    const detail = typeof err === "string" ? err : err?.error_user_msg ?? err?.message ?? "sem detalhe";
    const reasons = typeof err === "object"
      ? (err.details?.[0]?.errors ?? []).map((x) => x.message).join("; ") : "";
    throw new ProviderError(`Provedor respondeu ${res.status}: ${detail} ${reasons}`.trim().slice(0, 500), res.status, typeof err === "object" ? err.code : undefined);
  }
}
