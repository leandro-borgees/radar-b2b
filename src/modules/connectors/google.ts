/** Google Gmail, Drive e Agenda: escopos separados (só leitura), OAuth com PKCE e chamadas às APIs oficiais. */
import { createHash } from "node:crypto";
import { json, ProviderError, type Fetch } from "@/modules/ads/http";

export type Service = "google_gmail" | "google_drive" | "google_calendar" | "google_business";
export const SERVICES: Record<Service, { label: string; scopes: string[]; resources: string }> = {
  // gmail.compose ficou de fora de propósito: ele também permite enviar.
  google_gmail: { label: "Gmail", scopes: ["https://www.googleapis.com/auth/gmail.readonly"], resources: "rótulos" },
  google_drive: { label: "Google Drive", scopes: ["https://www.googleapis.com/auth/drive.readonly"], resources: "pastas e arquivos" },
  google_calendar: {
    label: "Google Agenda",
    scopes: ["https://www.googleapis.com/auth/calendar.calendarlist.readonly", "https://www.googleapis.com/auth/calendar.events.readonly"],
    resources: "agendas",
  },
  // A API só tem este escopo (também permite escrever). A resposta a avaliações tem chave e autorização próprias.
  google_business: { label: "Perfil da Empresa no Google", scopes: ["https://www.googleapis.com/auth/business.manage"], resources: "locais" },
};
export const isService = (v: string): v is Service => Object.hasOwn(SERVICES, v);

/**
 * Escrita opcional, em conexão separada (token e escopos próprios): a de leitura não muda.
 * gmail.compose é o menor escopo que cria rascunho, e ele TAMBÉM permite enviar: o envio é
 * bloqueado no produto (ver ./write). Na agenda, só eventos de agendas da própria conta.
 */
export type WriteService = "google_gmail_write" | "google_calendar_write";
export type Provider = Service | WriteService;
export const WRITE_SERVICES: Record<WriteService, { label: string; scopes: string[]; resources: string; reads: Service }> = {
  google_gmail_write: { label: "Rascunhos no Gmail", scopes: ["https://www.googleapis.com/auth/gmail.compose"], resources: "rascunhos", reads: "google_gmail" },
  google_calendar_write: {
    label: "Eventos na Google Agenda",
    scopes: ["https://www.googleapis.com/auth/calendar.events.owned", "https://www.googleapis.com/auth/calendar.calendarlist.readonly"],
    resources: "eventos", reads: "google_calendar",
  },
};
export const ALL_SERVICES = { ...SERVICES, ...WRITE_SERVICES };
export const isWriteService = (v: string): v is WriteService => Object.hasOwn(WRITE_SERVICES, v);

export const challenge = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

export function authorizeUrl(o: { service: Provider; clientId: string; redirectUri: string; state: string; verifier: string }) {
  return "https://accounts.google.com/o/oauth2/v2/auth?" + new URLSearchParams({
    client_id: o.clientId, redirect_uri: o.redirectUri, response_type: "code", scope: ALL_SERVICES[o.service].scopes.join(" "),
    access_type: "offline", prompt: "consent", state: o.state, code_challenge: challenge(o.verifier), code_challenge_method: "S256",
  });
}

export type Client = { clientId: string; clientSecret: string };
export async function exchangeCode(f: Fetch, client: Client, o: { code: string; verifier: string; redirectUri: string }) {
  const t = await json<{ access_token: string; refresh_token?: string; scope?: string }>(f, "https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      client_id: client.clientId, client_secret: client.clientSecret, code: o.code, code_verifier: o.verifier,
      grant_type: "authorization_code", redirect_uri: o.redirectUri,
    }),
  });
  if (!t.refresh_token) throw new Error("O Google não devolveu o token de atualização.");
  return t;
}

export async function refresh(f: Fetch, client: Client, refreshToken: string) {
  const t = await json<{ access_token: string }>(f, "https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      client_id: client.clientId, client_secret: client.clientSecret, refresh_token: refreshToken, grant_type: "refresh_token",
    }),
  });
  return t.access_token;
}

export const revokeToken = (f: Fetch, token: string) =>
  f("https://oauth2.googleapis.com/revoke", { method: "POST", body: new URLSearchParams({ token }) })
    .then((r) => r.ok, () => false);

export const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
export const DRIVE = "https://www.googleapis.com/drive/v3";
export const CALENDAR = "https://www.googleapis.com/calendar/v3";
export const BUSINESS_ACCOUNTS = "https://mybusinessaccountmanagement.googleapis.com/v1";
export const BUSINESS_INFO = "https://mybusinessbusinessinformation.googleapis.com/v1";

export const get = <T>(f: Fetch, token: string, url: string, params: Record<string, string> = {}) => {
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== "")).toString();
  return json<T>(f, q ? `${url}?${q}` : url, { headers: { Authorization: `Bearer ${token}` } }, { read: true });
};

export { ProviderError };
