import { json, type Fetch } from "./http";

export const GOOGLE_API_VERSION = "v26";
export const GOOGLE_SCOPES = ["https://www.googleapis.com/auth/adwords", "https://www.googleapis.com/auth/datamanager"];
export const digits = (v: string) => v.replace(/\D/g, "");
export const centsToMicros = (cents: number) => cents * 10_000;
export const microsToCents = (micros: string | number | undefined) => Math.round(Number(micros ?? 0) / 10_000);

export type GoogleAuth = { accessToken: string; loginCustomerId?: string; developerToken?: string };

const headers = (a: GoogleAuth): Record<string, string> => ({
  authorization: `Bearer ${a.accessToken}`,
  "content-type": "application/json",
  ...(a.loginCustomerId ? { "login-customer-id": digits(a.loginCustomerId) } : {}),
  ...(a.developerToken ? { "developer-token": a.developerToken } : {}),
});

/** GAQL paginado por pageToken. */
export async function search<T>(f: Fetch, auth: GoogleAuth, customerId: string, query: string): Promise<T[]> {
  const out: T[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 100; page++) {
    const r: { results?: T[]; nextPageToken?: string } = await json(f,
      `https://googleads.googleapis.com/${GOOGLE_API_VERSION}/customers/${digits(customerId)}/googleAds:search`,
      { method: "POST", headers: headers(auth), body: JSON.stringify({ query, ...(pageToken ? { pageToken } : {}) }) }, { read: true });
    out.push(...(r.results ?? []));
    pageToken = r.nextPageToken;
    if (!pageToken) return out;
  }
  throw new Error("Consulta grande demais: reduza o período.");
}
