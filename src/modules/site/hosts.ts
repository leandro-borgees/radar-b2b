/** Funções puras de domínio próprio, incorporação e origem de requisições. */
const HOST = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** Aceita "https://Loja.com.br/x" e devolve "loja.com.br". IP, localhost e lixo viram null. */
export function normalizeHost(input: string): string | null {
  const h = input.trim().toLowerCase().replace(/^https?:\/\//, "").split("/")[0].split(":")[0].replace(/\.$/, "");
  return HOST.test(h) ? h : null;
}

export const txtName = (host: string) => `_radar-verify.${host}`;
export const txtValue = (token: string) => `radar-verify=${token}`;
export const txtMatches = (records: string[][], token: string) => records.some((r) => r.join("").trim() === txtValue(token));

export function frameAncestors(allowedHosts: string[]) {
  const list = allowedHosts.map((h) => normalizeHost(h)).filter((h): h is string => !!h).map((h) => `https://${h}`);
  return `frame-ancestors ${["'self'", ...list].join(" ")}`;
}

const PASSTHROUGH = /^\/(api\/public|p\/|arte\/|_next\/|favicon\.ico)/;

/** Caminho interno para um domínio próprio. null = não reescrever. */
export function rewritePath(slug: string, pathname: string): string | null {
  if (PASSTHROUGH.test(pathname)) return null;
  return `/s/${slug}${pathname === "/" ? "" : pathname}`;
}

/** POSTs públicos só do próprio site: o Origin precisa bater com o Host atendido. */
export function sameOrigin(headers: Headers): boolean {
  const origin = headers.get("origin");
  const host = headers.get("x-forwarded-host") ?? headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host.split(",")[0].trim();
  } catch {
    return false;
  }
}

export const clientIp = (headers: Headers) =>
  headers.get("x-forwarded-for")?.split(",")[0].trim() || headers.get("x-real-ip") || "desconhecido";
