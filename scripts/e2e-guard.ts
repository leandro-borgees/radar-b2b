/**
 * Barreiras de segurança do e2e. Precisa ser o PRIMEIRO import: desliga envios reais e
 * troca o fetch antes de qualquer cliente existir.
 */
for (const name of new Set(["ALLOW_LIVE_SEND", "ALLOW_LIVE_ADS", "ALLOW_LIVE_CONVERSIONS",
  ...Object.keys(process.env).filter((k) => k.startsWith("ALLOW_LIVE_"))])) process.env[name] = "false";

const supabaseHost = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://ausente.invalid").host;
const forbidden = new Set<string>(["geobrindes"]);
const realFetch = globalThis.fetch;

/** Depois de registrado, nenhuma escrita que cite o identificador sai do processo. */
export const forbidInWrites = (value: string) => void forbidden.add(value);

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.host !== supabaseHost) throw new Error(`e2e: rede bloqueada para ${url.host}`);
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    const haystack = url.href + (typeof init?.body === "string" ? init.body : "");
    for (const value of forbidden) {
      if (haystack.includes(value)) throw new Error("e2e: escrita bloqueada, cita o workspace geobrindes");
    }
  }
  return realFetch(input, { ...init, redirect: "error" });
}) as typeof fetch;
