export type Fetch = typeof fetch;

export class ProviderError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

type ErrorBody = { error?: string | { message?: string; error_user_msg?: string; details?: { errors?: { message?: string }[] }[] } };

/** Nunca inclui URL, cabeçalhos ou corpo enviado na mensagem de erro (podem conter tokens). */
export async function json<T = Record<string, unknown>>(f: Fetch, url: string, init: RequestInit = {}): Promise<T> {
  const res = await f(url, { ...init, signal: AbortSignal.timeout(30_000) });
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const err = ((Array.isArray(body) ? body[0] : body) as ErrorBody | null)?.error;
    const detail = typeof err === "string" ? err : err?.error_user_msg ?? err?.message ?? "sem detalhe";
    const reasons = typeof err === "object"
      ? (err.details?.[0]?.errors ?? []).map((x) => x.message).join("; ") : "";
    throw new ProviderError(`Provedor respondeu ${res.status}: ${detail} ${reasons}`.trim().slice(0, 500), res.status);
  }
  return body as T;
}
