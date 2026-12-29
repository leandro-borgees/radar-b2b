import { json, type Fetch } from "./http";

export const META_API_VERSION = "v27.0";
export const META_SCOPES = ["ads_management", "ads_read"];
export const metaUrl = (path: string) => `https://graph.facebook.com/${META_API_VERSION}/${path}`;
export const actId = (id: string) => `act_${id.replace(/\D/g, "")}`;

export const metaGet = <T = Record<string, unknown>>(f: Fetch, token: string, path: string, params: Record<string, string> = {}) =>
  json<T>(f, `${metaUrl(path)}?${new URLSearchParams(params)}`, { headers: { authorization: `Bearer ${token}` } }, { read: true });

export function metaPost(f: Fetch, token: string, path: string, params: Record<string, unknown>) {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) body.set(k, typeof v === "string" ? v : JSON.stringify(v));
  return json<{ id?: string; success?: boolean }>(f, metaUrl(path),
    { method: "POST", headers: { authorization: `Bearer ${token}` }, body });
}

