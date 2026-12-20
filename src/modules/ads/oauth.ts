import { newToken } from "@/lib/crypto";

export const OAUTH_COOKIE = "ads_oauth";
export type OAuthState = { state: string; workspaceId: string; connectionId: string };

export const newState = (workspaceId: string, connectionId: string): OAuthState =>
  ({ state: newToken(), workspaceId, connectionId });

/** O state da URL precisa bater com o cookie httpOnly e com o workspace atual. */
export function readState(cookie: string | undefined, state: string | null, workspaceId: string): OAuthState | null {
  if (!cookie || !state) return null;
  try {
    const s = JSON.parse(cookie) as OAuthState;
    return s.state === state && s.workspaceId === workspaceId ? s : null;
  } catch {
    return null;
  }
}
