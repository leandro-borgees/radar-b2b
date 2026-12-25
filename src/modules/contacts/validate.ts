/**
 * Validação técnica: sintaxe e domínio (MX). Não prova que o contato pertence à empresa:
 * no máximo "provável". "Validado" só por confirmação humana.
 */
import { Resolver } from "node:dns/promises";
import { normalizeEmail, type Status } from "./classify";

export type DomainCheck = "mx" | "address_only" | "none" | "unknown";
export type Dns = { mx: (domain: string) => Promise<{ exchange: string }[]>; address: (domain: string) => Promise<string[]> };
export type Verdict = { status: Extract<Status, "probable" | "discovered" | "invalid">; confidence: number; checked: boolean; note: string };

export function systemDns(): Dns {
  const r = new Resolver({ timeout: 3000, tries: 2 });
  return {
    mx: (d) => r.resolveMx(d),
    address: (d) => r.resolve4(d).catch((e: { code?: string }) => {
      if (e.code === "ENODATA") return r.resolve6(d);
      throw e;
    }),
  };
}

const missing = (e: unknown) => ["ENOTFOUND", "ENODATA"].includes((e as { code?: string }).code ?? "");

/** Falha de rede ou do servidor DNS é "unknown": nunca vira inválido. */
export async function checkDomain(domain: string, dns: Dns = systemDns()): Promise<DomainCheck> {
  try {
    const mx = await dns.mx(domain);
    if (mx.length) return mx.every((m) => !m.exchange || m.exchange === ".") ? "none" : "mx";
  } catch (e) {
    if (!missing(e)) return "unknown";
    if ((e as { code?: string }).code === "ENOTFOUND") return "none";
  }
  try { return (await dns.address(domain)).length ? "address_only" : "none"; }
  catch (e) { return missing(e) ? "none" : "unknown"; }
}

export function judgeEmail(email: string, companyDomain: string | null, check: DomainCheck): Verdict {
  if (!normalizeEmail(email)) return { status: "invalid", confidence: 0, checked: true, note: "sintaxe inválida" };
  const host = email.split("@")[1].toLowerCase();
  const own = Boolean(companyDomain && (host === companyDomain || host.endsWith(`.${companyDomain}`)));
  if (check === "none") return { status: "invalid", confidence: 0, checked: true, note: "domínio não recebe e-mail" };
  if (check === "unknown") return { status: "discovered", confidence: own ? 40 : 25, checked: false, note: "domínio não verificado" };
  if (check === "address_only") return { status: "discovered", confidence: 35, checked: true, note: "domínio sem registro MX" };
  return { status: "probable", confidence: own ? 70 : 45, checked: true, note: own ? "domínio da empresa com MX" : "outro domínio, com MX" };
}

export function judgePhone(phone: string): Verdict {
  return /^55[1-9]{2}(9\d{8}|[2-5]\d{7})$/.test(phone) && !/(\d)\1{7,}$/.test(phone)
    ? { status: "probable", confidence: 55, checked: true, note: "formato de telefone brasileiro" }
    : { status: "invalid", confidence: 0, checked: true, note: "formato inválido" };
}
