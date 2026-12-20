/** Busca HTTP com proteção SSRF. Sem dependências de Next: roda no worker. */
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { gunzipSync } from "node:zlib";

export const USER_AGENT = "RadarB2B/1.0 (coletor de eventos)";
export class BlockedError extends Error {}

const v4 = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3]] as const) v4.addSubnet(net, bits, "ipv4");
const v6global = new BlockList();
v6global.addSubnet("2000::", 3, "ipv6");
const v6special = new BlockList();
for (const [net, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) v6special.addSubnet(net, bits, "ipv6");

export function isBlockedIp(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return v4.check(ip, "ipv4");
  // IPv6: só unicast global, fora das faixas especiais (mapeados, locais etc. ficam de fora).
  if (family === 6) return !v6global.check(ip, "ipv6") || v6special.check(ip, "ipv6");
  return true;
}

/** Valida esquema, porta, credenciais e IP literal. O DNS é validado na conexão. */
export function checkUrl(input: string | URL): URL {
  let url: URL;
  try { url = new URL(input); } catch { throw new BlockedError("URL inválida."); }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new BlockedError("Somente http e https.");
  if (url.username || url.password) throw new BlockedError("URL com credenciais não é permitida.");
  if (url.port) throw new BlockedError("Somente as portas padrão.");
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (host === "localhost" || /\.(localhost|local|internal)$/.test(host)) throw new BlockedError("Endereço local bloqueado.");
  if (isIP(host) && isBlockedIp(host)) throw new BlockedError("Endereço privado ou local bloqueado.");
  return url;
}

type Resolver = (host: string, cb: (err: Error | null, list: LookupAddress[]) => void) => void;
const systemResolver: Resolver = (host, cb) => dnsLookup(host, { all: true }, cb);

/** Lookup usado pelo próprio socket: o IP validado é o IP conectado (sem DNS rebinding). */
export const guardedLookup = (resolve: Resolver = systemResolver): LookupFunction => (host, options, callback) => {
  resolve(host, (err, list) => {
    const fail = err ?? (!list.length || list.some((a) => isBlockedIp(a.address))
      ? new BlockedError("O domínio aponta para endereço privado ou local.") : null);
    if (fail) return callback(fail, "", 4);
    if (options.all) return callback(null, list);
    callback(null, list[0].address, list[0].family);
  });
};

export type RawResponse = { status: number; headers: Record<string, string | string[] | undefined>; body: Buffer };
export type Transport = (url: URL, limits: { timeoutMs: number; maxBytes: number }) => Promise<RawResponse>;

const nodeTransport: Transport = (url, { timeoutMs, maxBytes }) => new Promise((resolve, reject) => {
  const req = (url.protocol === "https:" ? https : http).request(url, {
    agent: false, lookup: guardedLookup(), signal: AbortSignal.timeout(timeoutMs),
    headers: { "user-agent": USER_AGENT, accept: "*/*", "accept-encoding": "identity" },
  }, (res) => {
    const chunks: Buffer[] = [];
    let size = 0;
    res.on("data", (c: Buffer) => {
      size += c.length;
      if (size > maxBytes) req.destroy(new Error("Resposta maior que o limite."));
      else chunks.push(c);
    });
    res.on("error", reject);
    res.on("end", () => {
      try {
        let body = Buffer.concat(chunks);
        if (res.headers["content-encoding"] === "gzip") body = gunzipSync(body, { maxOutputLength: maxBytes });
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body });
      } catch (e) { reject(e); }
    });
  });
  req.on("error", reject);
  req.end();
});

export async function safeFetch(input: string, o: {
  timeoutMs?: number; maxBytes?: number; transport?: Transport;
  /** Chamado antes de cada salto (inclusive redirects), ex.: robots.txt. */
  beforeHop?: (url: URL) => Promise<void>;
} = {}) {
  const limits = { timeoutMs: o.timeoutMs ?? 15_000, maxBytes: o.maxBytes ?? 2_000_000 };
  let url = checkUrl(input);
  for (let hop = 0; hop <= 3; hop++) {
    await o.beforeHop?.(url);
    const res = await (o.transport ?? nodeTransport)(url, limits);
    const location = res.headers.location;
    if (res.status >= 300 && res.status < 400 && typeof location === "string") {
      url = checkUrl(new URL(location, url));
      if (/\/(login|signin|sign-in|entrar|auth)(\/|$)/i.test(url.pathname)) throw new BlockedError("A fonte exige login.");
      continue;
    }
    return { ...res, url: url.href };
  }
  throw new Error("Redirecionamentos demais.");
}

export function decodeBody(body: Buffer, contentType = ""): string {
  const charset = /charset=["']?([\w-]+)/i.exec(contentType)?.[1];
  try {
    return new TextDecoder(charset ?? "utf-8", { fatal: !charset }).decode(body);
  } catch {
    return new TextDecoder("windows-1252").decode(body);
  }
}
